import "server-only";
import { WEEKLY_UNSUBSCRIBE_PAGE_PATH } from "@/lib/weekly-unsubscribe";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { UNSUBSCRIBE_TOKEN_SHAPE } from "@/server/security/unsubscribe-token";
import { weeklyUnsubscribeByToken } from "./weekly-unsubscribe";

/**
 * `/api/email/weekly-unsubscribe?token=…` (plan `docs/plans/weekly-unsubscribe.md` §4; RFC 8058 §3.1).
 *
 * POST is the one-click a mailbox provider sends from its own servers: no cookies or session are read and there is
 * **no same-origin check** by design (the provider's POST has no Origin of ours; the signed token is the only
 * authority; DECISIONS 7 Dec, beside SECURITY §5). The body (≤ 1 KB, urlencoded or multipart) must be exactly
 * `List-Unsubscribe=One-Click`. Answers: 200 empty (off now, or already off), 400 with one body for anything invalid
 * (bad body, bad/expired token, ex-owner, blocked or erased: no oracle), 429/503 with Retry-After from the limits.
 * Never a redirect (RFC 8058 §3.2).
 *
 * GET never writes (mail scanners fetch links): a 303 to the confirm page on APP_URL, carrying the token only when it
 * has the signed shape (re-encoded), so the redirect can't be pointed anywhere else.
 */

const MAX_BODY_BYTES = 1024;
const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const ONE_CLICK_FIELD = "List-Unsubscribe";
const ONE_CLICK_VALUE = "One-Click";

const invalid = (): Response =>
  Response.json(
    { error: { code: "INVALID", message: "This link no longer works." } },
    { status: 400, headers: NO_STORE },
  );

/** The body, or null when it is over the limit (by Content-Length up front, and by counting while reading). */
async function readBounded(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** True when the body is exactly `List-Unsubscribe=One-Click` (one field, one value), urlencoded or multipart. */
async function isOneClickBody(request: Request): Promise<boolean> {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  const isForm = type.startsWith("application/x-www-form-urlencoded");
  const isMultipart = type.startsWith("multipart/form-data");
  if (!isForm && !isMultipart) return false;
  const text = await readBounded(request);
  if (text === null) return false;
  let entries: [string, FormDataEntryValue][];
  try {
    entries = isForm
      ? [...new URLSearchParams(text).entries()]
      : [
          ...(
            await new Response(text, {
              headers: { "content-type": request.headers.get("content-type") ?? "" },
            }).formData()
          ).entries(),
        ];
  } catch {
    return false;
  }
  if (entries.length !== 1) return false;
  const [name, value] = entries[0] ?? [];
  return name === ONE_CLICK_FIELD && value === ONE_CLICK_VALUE;
}

export async function weeklyUnsubscribePost(request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get("token");
  const ip = clientIp(request.headers);
  try {
    // A bad body counts against the per-IP limit like a bad token (null is never a valid token).
    const outcome = await weeklyUnsubscribeByToken(
      (await isOneClickBody(request)) ? token : null,
      ip,
    );
    return outcome === "done" ? new Response(null, { status: 200, headers: NO_STORE }) : invalid();
  } catch (err) {
    if (isAppError(err) && (err.code === "RATE_LIMITED" || err.code === "UNAVAILABLE")) {
      const wait = err.retryAfterSec ?? UNAVAILABLE_RETRY_SEC;
      return Response.json(
        { error: { code: err.code, message: err.message } },
        {
          status: err.code === "RATE_LIMITED" ? 429 : 503,
          headers: { ...NO_STORE, "Retry-After": String(wait) },
        },
      );
    }
    // Never the URL or the token.
    log().error({ err, route: "weekly-unsubscribe" }, "weekly email one-click unsubscribe failed");
    throw err;
  }
}

export function weeklyUnsubscribeGet(request: Request): Response {
  const token = new URL(request.url).searchParams.get("token");
  const target = new URL(WEEKLY_UNSUBSCRIBE_PAGE_PATH, env().APP_URL);
  if (token !== null && UNSUBSCRIBE_TOKEN_SHAPE.test(token))
    target.searchParams.set("token", token);
  return new Response(null, {
    status: 303,
    headers: { Location: target.toString(), ...NO_STORE },
  });
}
