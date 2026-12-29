import "server-only";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { presignCreditNoteDownload, privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { creditNotePdfJob, creditNotePdfKey, readCreditNote } from "@/server/repos/credit-notes";
import { readFailedFileRefs } from "@/server/repos/file-jobs";
import { ipLimit, limiterRedis, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { audit } from "./audit";
import { CREDIT_NOTE_ISSUERS } from "./credit-notes";
import { claimFileRetry, fileFailed, limitFileRetry, wantsJson, wantsRetry } from "./file-jobs";
import { INVOICE_DOWNLOAD_LIMITS, NOT_READY_RETRY_SEC, REGEN_EVERY_SEC } from "./invoice-download";
import { errorResponse } from "./receipt-download";

/**
 * Credit note PDF downloads (P2-12 step E, C-133): `/api/admin/credit-notes/<id>`, admin owner/finance only (no
 * shop route: delivery is the admin download). GET only. The invoice download's order and limits: per-IP limit →
 * authorisation → per-user limit → the scoped read and its audit row (one transaction) → a 303 to a 60 s presigned
 * GET. Limits fail closed (money records). Unknown, malformed or invisible id → the same 404. No PDF yet → 409, and
 * one `pdf:credit-note` request under the admin's own scope at most once per REGEN_EVERY_SEC. fix-qa-1212 (S2, S5,
 * M6), as the invoice download: a failed PDF is 409 `FILE_FAILED` and asks for nothing; Try again (`?retry=1`) passes
 * the file retry limit and claim, then asks once; `Accept: application/json` turns the 303 into `{ url }`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that credit note." } },
    { status: 404, headers: NO_STORE },
  );

const notReady = (): Response =>
  Response.json(
    {
      error: {
        code: "NOT_READY",
        message: "This credit note is being prepared. Please try again in a minute.",
      },
    },
    { status: 409, headers: { ...NO_STORE, "Retry-After": String(NOT_READY_RETRY_SEC) } },
  );

const regenSlotKey = (creditNoteId: string) =>
  `${env().REDIS_KEY_PREFIX}credit-note-pdf-regen:${creditNoteId}`;

/** One `pdf:credit-note` request per credit note per REGEN_EVERY_SEC; Redis down → nothing written. */
async function firstRegenRequest(creditNoteId: string): Promise<boolean> {
  try {
    return (
      (await limiterRedis().set(regenSlotKey(creditNoteId), "1", "EX", REGEN_EVERY_SEC, "NX")) ===
      "OK"
    );
  } catch (err) {
    log().warn({ creditNoteId, err }, "credit note pdf regeneration skipped: redis unavailable");
    return false;
  }
}

/** After a Try again: the slot starts over, so a download right after doesn't ask a second time. */
async function restartRegenSlot(creditNoteId: string): Promise<void> {
  try {
    await limiterRedis().set(regenSlotKey(creditNoteId), "1", "EX", REGEN_EVERY_SEC);
  } catch (err) {
    log().warn({ creditNoteId, err }, "credit note pdf regeneration slot not restarted");
  }
}

/** admin-scope: an audited download of one credit note by id (owner/finance), not a cross-shop listing. */
async function readForDownload(
  scope: AdminScope,
  creditNoteId: string,
  ip: string,
  retry: boolean,
): Promise<{ key: string; number: string; state: "ready" | "preparing" | "failed" } | null> {
  return transaction(scope, async (tx) => {
    const row = await readCreditNote(scope, creditNoteId, tx);
    if (!row) return null;
    // Only the key this credit note's file can have: a stored key that differs is never followed.
    const key = creditNotePdfKey(row);
    const job = creditNotePdfJob(row.currency);
    const ready = row.pdfKey === key && (await privateStorage.exists(key));
    // The id of the row this scoped read returned (M4), never the request's.
    const failed =
      !ready && (await readFailedFileRefs(scope, `pdf/${job}`, [row.id], tx)).has(row.id);
    const retried = failed && retry && (await claimFileRetry(scope, `pdf/${job}`, row.id));
    if (retried) await restartRegenSlot(row.id);
    await audit(tx, {
      actor: scope,
      action: ready ? "credit_note.download" : "credit_note.download_not_ready",
      entity: "credit_note",
      entityId: row.id,
      meta: {
        shopId: row.shopId,
        number: row.number,
        invoiceId: row.invoiceId,
        ...(failed ? { failed: true } : {}),
        ...(retried ? { retried: true } : {}),
      },
      ip,
    });
    if (retried || (!ready && !failed && (await firstRegenRequest(row.id)))) {
      await writeOutbox(scope, tx, "pdf", job, { creditNoteId: row.id });
      log().info(
        { creditNoteId: row.id, shopId: row.shopId },
        "credit note pdf regeneration requested",
      );
    }
    return {
      key,
      number: row.number,
      state: ready ? "ready" : failed && !retried ? "failed" : "preparing",
    };
  });
}

export async function downloadCreditNotePdf(
  request: Request,
  creditNoteId: string,
): Promise<Response> {
  try {
    const ip = clientIp(request.headers);
    const perIp = ipLimit("credit-note-pdf", ip, INVOICE_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const scope = await requireAdminRole(CREDIT_NOTE_ISSUERS, await currentPrincipal());
    await limitOrThrow({
      key: userKey("credit-note-pdf", scope.userId),
      ...INVOICE_DOWNLOAD_LIMITS.user,
      onError: "closed",
    });
    const retry = wantsRetry(request);
    if (retry) await limitFileRetry(scope);
    if (!UUID.test(creditNoteId)) return notFound();
    const found = await readForDownload(scope, creditNoteId.toLowerCase(), ip, retry);
    if (!found) return notFound();
    if (found.state === "failed") return fileFailed();
    if (found.state === "preparing") return notReady();
    const url = await presignCreditNoteDownload(found.key, `credit-note-${found.number}.pdf`);
    if (wantsJson(request)) return Response.json({ url }, { headers: NO_STORE });
    return new Response(null, { status: 303, headers: { Location: url, ...NO_STORE } });
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
