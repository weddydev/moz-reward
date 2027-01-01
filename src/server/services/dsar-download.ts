import "server-only";
import { createHash } from "node:crypto";
import { DSAR_DOWNLOAD_PATH, dsarFileName } from "@/lib/dsar";
import { assertReviewMay } from "@/server/auth/review-actions";
import { requireCustomer } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { type CustomerScope, publicScope, type PublicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { env } from "@/server/env";
import { AppError, isAppError } from "@/server/errors";
import { ObjectTooLarge, privateStorage } from "@/server/integrations/storage";
import { DSAR_MAX_BYTES, dsarFileKey } from "@/server/jobs/dsar-export-job";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { takeDsarDownload } from "@/server/repos/data-requests";
import { readUrlencodedForm } from "@/server/security/body";
import { takeCountedPlace } from "@/server/security/counted-places";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { audit } from "@/server/services/audit";

/**
 * DSAR downloads (P2-13 step C, PRODUCT §17; plan §5 [10]). Two ways in, both POST with an `Origin` check (a
 * form body, never a URL, so the token can't land in history, logs or a Referer):
 *   - `POST /api/me/data-export`: the signed-in customer, form `requestId`;
 *   - `POST /api/data-export`: the emailed link, form `requestId` + `token` (the page reads them from the URL
 *     fragment, which no server sees). No session needed: a blocked customer keeps the right of access.
 * The definer `dsar_take_download` (0072) decides and counts in one statement: a ready export, its file still
 * there, within 7 days of being ready (the link: also before its own expiry), at most 5 downloads in all. Limits
 * fail closed (a bulk export of personal data). Each download is audited. Admins never download (no route takes
 * an admin scope; the definer answers only to the token or the customer it belongs to).
 */

export const DSAR_DOWNLOAD_LIMITS = {
  ip: { max: 20, windowSec: 60 },
  user: { max: 10, windowSec: 600 },
} as const;

/**
 * Reads of one export at once (P5-14): each holds the whole zip in memory. Two, so a double click still works. A place
 * is given back when its read ends; one lost with the server frees itself after `ttlSec`, which is longer than a read
 * can take (the storage timeout is 15 s).
 */
const READS_AT_ONCE = { max: 2, ttlSec: 60 } as const;

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_FORM_BYTES = 1024;
const LINK_SCOPE = publicScope("P2-13: a DSAR download through the emailed link's token");

type Reason = "expired" | "unavailable" | "limited" | "denied";

/** Back to the page with a short reason it turns into a message (no detail in the URL). */
function backTo(path: string, reason: Reason): Response {
  const url = new URL(path, env().APP_URL);
  url.searchParams.set("data", reason);
  return new Response(null, { status: 303, headers: { Location: url.toString(), ...NO_STORE } });
}

function reasonFor(err: AppError): Reason {
  if (err.code === "RATE_LIMITED") return "limited";
  if (err.code === "UNAVAILABLE") return "unavailable";
  if (err.code === "NOT_FOUND" || err.code === "VALIDATION" || err.code === "PAYLOAD_TOO_LARGE")
    return "expired";
  return "denied";
}

const sha256Hex = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

type Taker = CustomerScope | PublicScope;

/** The definer's answer for this caller, with a key this request's file can have; anything else is NOT_FOUND. */
async function takeIn(
  tx: Transaction,
  scope: Taker,
  requestId: string,
  tokenHash: string | null,
): Promise<{ fileKey: string; downloads: number }> {
  const taken = await takeDsarDownload(scope, requestId, tokenHash, tx);
  if (!taken || taken.fileKey !== dsarFileKey({ userId: taken.userId, id: requestId }))
    throw new AppError("NOT_FOUND");
  return taken;
}

/** Asks the definer which file this caller may have now, and rolls its count back: nothing is used up or held. */
async function allowedFileKey(
  scope: Taker,
  requestId: string,
  tokenHash: string | null,
): Promise<string> {
  const asked: { fileKey?: string } = {};
  const undo = new Error("dsar download: asked only, rolled back");
  try {
    await transaction(scope, async (tx) => {
      asked.fileKey = (await takeIn(tx, scope, requestId, tokenHash)).fileKey;
      throw undo;
    });
  } catch (err) {
    if (err !== undo) throw err;
  }
  if (!asked.fileKey) throw new AppError("NOT_FOUND");
  return asked.fileKey;
}

/** The export's file, never more than the job can have written; a bigger one is no export of ours. */
async function readExport(fileKey: string): Promise<Buffer> {
  try {
    const file = await privateStorage.get(fileKey, DSAR_MAX_BYTES);
    if (!file) throw new AppError("NOT_FOUND");
    return file.body;
  } catch (err) {
    if (!(err instanceof ObjectTooLarge)) throw err;
    log().error({ err }, "dsar download: the stored export is over the size cap");
    throw new AppError("FORBIDDEN");
  }
}

/**
 * Takes one download and returns the zip: NOT_FOUND for an unknown, foreign, expired, used-up or swept export,
 * and for a stored key that isn't the one this request's file can have.
 */
async function take(
  scope: Taker,
  requestId: string,
  tokenHash: string | null,
  ip: string,
): Promise<{ body: Buffer; fileName: string }> {
  // [L9] A download is used up only when the zip was really read, and no row lock or connection is held for the
  // read (it can take the storage timeout): ask, read, then count and audit in one transaction. That second answer
  // decides: used up, expired, erased or swept in between, and the bytes are dropped.
  const fileKey = await allowedFileKey(scope, requestId, tokenHash);
  // Only a caller the database allows gets this far, so nobody else can use up an export's places.
  const place = await takeCountedPlace({
    key: `${env().REDIS_KEY_PREFIX}dsar-read:${requestId}`,
    max: READS_AT_ONCE.max,
    ttlSec: READS_AT_ONCE.ttlSec,
    message: "This download has already started. Please wait a minute and try again.",
    retryAfterSec: READS_AT_ONCE.ttlSec,
    name: "dsar-read",
  });
  try {
    const body = await readExport(fileKey);
    await transaction(scope, async (tx) => {
      const taken = await takeIn(tx, scope, requestId, tokenHash);
      if (taken.fileKey !== fileKey) throw new AppError("NOT_FOUND");
      await audit(tx, {
        actor: scope,
        action: "data_request.downloaded",
        entity: "data_request",
        entityId: requestId,
        meta: { via: tokenHash ? "link" : "account", downloads: taken.downloads },
        ip,
      });
    });
    return { body, fileName: dsarFileName(new Date()) };
  } finally {
    await place.giveBack();
  }
}

function zipResponse(file: { body: Buffer; fileName: string }): Response {
  return new Response(new Uint8Array(file.body), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "Content-Length": String(file.body.length),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": FILE_CSP,
      ...NO_STORE,
    },
  });
}

/** The Me page section a refused own download returns to. */
export const DSAR_ME_PATH = "/me";

/** `POST /api/me/data-export`: the signed-in customer's own export (form `requestId`). */
export async function downloadOwnDsarRoute(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request.headers);
    const perIp = ipLimit("dsar-dl", ip, DSAR_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const requestId = (
      (await readUrlencodedForm(request, MAX_FORM_BYTES)).get("requestId") ?? ""
    ).toLowerCase();
    const principal = await currentPrincipal();
    if (!principal) throw new AppError("UNAUTHENTICATED");
    assertReviewMay(principal, "me.data.download");
    const scope = await requireCustomer(principal);
    await limitOrThrow({
      key: userKey("dsar-dl", scope.userId),
      ...DSAR_DOWNLOAD_LIMITS.user,
      onError: "closed",
    });
    if (!UUID.test(requestId)) return backTo(DSAR_ME_PATH, "expired");
    return zipResponse(await take(scope, requestId, null, ip));
  } catch (err) {
    if (isAppError(err)) {
      if (err.code === "UNAUTHENTICATED") {
        return Response.json(
          { error: { code: err.code, message: err.message } },
          { status: 401, headers: NO_STORE },
        );
      }
      return backTo(DSAR_ME_PATH, reasonFor(err));
    }
    log().error({ err }, "dsar download failed");
    throw err;
  }
}

/** `POST /api/data-export`: the emailed link (form `requestId` + `token`); no session needed. */
export async function downloadDsarByLinkRoute(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request.headers);
    const perIp = ipLimit("dsar-link-dl", ip, DSAR_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const form = await readUrlencodedForm(request, MAX_FORM_BYTES);
    const requestId = (form.get("requestId") ?? "").toLowerCase();
    const token = form.get("token") ?? "";
    if (!UUID.test(requestId) || !TOKEN.test(token)) return backTo(DSAR_DOWNLOAD_PATH, "expired");
    return zipResponse(await take(LINK_SCOPE, requestId, sha256Hex(token), ip));
  } catch (err) {
    if (isAppError(err)) return backTo(DSAR_DOWNLOAD_PATH, reasonFor(err));
    log().error({ err }, "dsar link download failed");
    throw err;
  }
}
