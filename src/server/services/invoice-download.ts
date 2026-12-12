import "server-only";
import { parseShopId } from "@/lib/brand";
import { DOWNLOAD_COPY } from "@/lib/file-download";
import { requireAdminRole, requireShopRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope, ShopScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { presignInvoiceDownload, privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readFailedFileRefs } from "@/server/repos/file-jobs";
import { invoicePdfKey, readInvoice } from "@/server/repos/invoices";
import { ipLimit, limiterRedis, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { audit } from "./audit";
import { claimFileRetry, limitFileRetry } from "./file-jobs";
import { errorResponse } from "./receipt-download";

/**
 * Invoice PDF downloads (P2-09 design "Downloads"): the admin's (`/api/admin/invoices/<id>`, owner/finance) and the
 * shop owner's (`/api/shops/<shopId>/invoices/<id>`, owner role, the invoice's shop only; the invoice mail links
 * here, sign-in first). GET only.
 *
 * Order: per-IP limit → authorisation → per-user limit (30/min) → the scoped read and its audit row (one
 * transaction) → a 303 to a presigned GET (60 s, attachment, no-store). Limits fail closed (money records). An
 * invoice that doesn't exist, isn't the caller's, or has a malformed id gets the same 404. No PDF yet → 409 "being
 * prepared"; for an admin that is also the "re-run PDF" path (design LOW item): one `pdf:invoice` row under the
 * admin's own scope, at most once per invoice per REGEN_EVERY_SEC, for a job whose producer was removed.
 *
 * fix-qa-1212 (S2, S5, M6): a PDF whose newest job failed for good answers 409 `FILE_FAILED` (one fixed message, never
 * the error) and asks for nothing; an admin's Try again (`?retry=1`) passes the file retry limit and claim, then asks
 * once (the new job makes it "not failed"). The shop owner can't ask again: regeneration is the admin's. With
 * `Accept: application/json` a ready PDF answers `{ url }` instead of the 303, so the page's button can open it.
 */

export const INVOICE_DOWNLOAD_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
} as const;

export const REGEN_EVERY_SEC = 600;
export const NOT_READY_RETRY_SEC = 30;

export type InvoiceDownload = { kind: "admin" } | { kind: "shop"; shopId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that invoice." } },
    { status: 404, headers: NO_STORE },
  );

const notReady = (): Response =>
  Response.json(
    {
      error: {
        code: "NOT_READY",
        message: "This invoice is being prepared. Please try again in a minute.",
      },
    },
    { status: 409, headers: { ...NO_STORE, "Retry-After": String(NOT_READY_RETRY_SEC) } },
  );

const seeOther = (location: string): Response =>
  new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });

/** S2: the same signed URL for a button that fetches (one audit row, as the 303). */
const fileUrl = (url: string): Response => Response.json({ url }, { headers: NO_STORE });

export const FILE_FAILED_MESSAGE = DOWNLOAD_COPY.failed;
/** The shop owner can't regenerate; a dead-lettered job is on the admins' System page. */
export const FILE_FAILED_TEAM_TOLD = DOWNLOAD_COPY.failedTeamTold;

export const fileFailed = (message: string = FILE_FAILED_MESSAGE): Response =>
  Response.json({ error: { code: "FILE_FAILED", message } }, { status: 409, headers: NO_STORE });

export const wantsJson = (request: Request): boolean =>
  (request.headers.get("accept") ?? "").includes("application/json");

export const wantsRetry = (request: Request): boolean =>
  new URL(request.url).searchParams.get("retry") === "1";

/** One `pdf:invoice` request per invoice per REGEN_EVERY_SEC; Redis down → nothing written (retry later). */
const regenSlotKey = (invoiceId: string) =>
  `${env().REDIS_KEY_PREFIX}invoice-pdf-regen:${invoiceId}`;

async function firstRegenRequest(invoiceId: string): Promise<boolean> {
  try {
    return (
      (await limiterRedis().set(regenSlotKey(invoiceId), "1", "EX", REGEN_EVERY_SEC, "NX")) === "OK"
    );
  } catch (err) {
    log().warn({ invoiceId, err }, "invoice pdf regeneration skipped: redis unavailable");
    return false;
  }
}

/** After a Try again: the slot starts over, so a download right after doesn't ask a second time. */
async function restartRegenSlot(invoiceId: string): Promise<void> {
  try {
    await limiterRedis().set(regenSlotKey(invoiceId), "1", "EX", REGEN_EVERY_SEC);
  } catch (err) {
    log().warn(
      { invoiceId, err },
      "invoice pdf regeneration slot not restarted: redis unavailable",
    );
  }
}

async function releaseRegenSlot(invoiceId: string): Promise<void> {
  try {
    await limiterRedis().del(regenSlotKey(invoiceId));
  } catch (err) {
    log().warn({ invoiceId, err }, "invoice pdf regeneration slot not released: redis unavailable");
  }
}

type Found = { key: string; number: string; state: "ready" | "preparing" | "failed" } | null;

/**
 * The scoped read, then (outside any transaction, P2-16) the storage check and, for an admin with no PDF, the
 * regeneration slot in Redis, then the audit row and the regeneration request in one transaction: a slow storage
 * or Redis call never holds a database connection or its snapshot open.
 * admin-scope: an audited download of one invoice by id (owner/finance), not a cross-shop listing.
 */
async function readForDownload(
  scope: AdminScope | ShopScope,
  invoiceId: string,
  ip: string,
  retry: boolean,
): Promise<Found> {
  const row = await transaction(scope, (tx) => readInvoice(scope, invoiceId, tx));
  // RLS lets a shop owner read only their own shop's invoices; the route's shop must match too.
  if (!row || (scope.kind === "shop" && row.shopId !== scope.shopId)) return null;
  // Only the key this invoice's file can have: a stored key that differs is never followed.
  const key = invoicePdfKey(row);
  const ready = row.pdfKey === key && (await privateStorage.exists(key));
  // Asked only after the scoped read found this invoice (M4): its own id, never the request's.
  const failed = !ready && (await readFailedFileRefs(scope, "pdf/invoice", [row.id])).has(row.id);
  // A failed PDF is asked for again only by an admin's Try again, once per failed job (M6).
  const retried =
    failed &&
    retry &&
    scope.kind === "admin" &&
    (await claimFileRetry(scope, "pdf/invoice", row.id));
  if (retried) await restartRegenSlot(row.id);
  const regen =
    retried || (!ready && !failed && scope.kind === "admin" && (await firstRegenRequest(row.id)));
  // The read and the audit row are two transactions a few milliseconds apart (accepted, P2-16 step A review): the
  // audit records an access the read has just authorised, and nothing is served before it commits.
  await transaction(scope, async (tx) => {
    await audit(tx, {
      actor: scope,
      action: ready ? "invoice.download" : "invoice.download_not_ready",
      entity: "invoice",
      entityId: row.id,
      meta: {
        shopId: row.shopId,
        number: row.number,
        ...(failed ? { failed: true } : {}),
        ...(retried ? { retried: true } : {}),
      },
      ip,
    });
    if (regen) {
      await writeOutbox(scope, tx, "pdf", "invoice", { invoiceId: row.id });
      log().info({ invoiceId: row.id, shopId: row.shopId }, "invoice pdf regeneration requested");
    }
  }).catch(async (err: unknown) => {
    // Nothing was written: give the slot back so the next download asks again (not 10 minutes later).
    if (regen) await releaseRegenSlot(row.id);
    throw err;
  });
  return {
    key,
    number: row.number,
    state: ready ? "ready" : failed && !retried ? "failed" : "preparing",
  };
}

export async function downloadInvoicePdf(
  request: Request,
  which: InvoiceDownload,
  invoiceId: string,
): Promise<Response> {
  try {
    const ip = clientIp(request.headers);
    const perIp = ipLimit("invoice-pdf", ip, INVOICE_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const principal = await currentPrincipal();
    let scope: AdminScope | ShopScope;
    if (which.kind === "admin") {
      scope = await requireAdminRole(["owner", "finance"], principal);
    } else {
      const shopId = parseShopId(which.shopId);
      if (!shopId) return notFound();
      scope = await requireShopRole(shopId, ["owner"], principal);
    }
    await limitOrThrow({
      key: userKey("invoice-pdf", scope.userId),
      ...INVOICE_DOWNLOAD_LIMITS.user,
      onError: "closed",
    });
    const retry = scope.kind === "admin" && wantsRetry(request);
    if (retry) await limitFileRetry(scope);
    if (!UUID.test(invoiceId)) return notFound();
    const found = await readForDownload(scope, invoiceId.toLowerCase(), ip, retry);
    if (!found) return notFound();
    if (found.state === "failed")
      return fileFailed(scope.kind === "admin" ? FILE_FAILED_MESSAGE : FILE_FAILED_TEAM_TOLD);
    if (found.state === "preparing") return notReady();
    const url = await presignInvoiceDownload(found.key, `invoice-${found.number}.pdf`);
    return wantsJson(request) ? fileUrl(url) : seeOther(url);
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
