import "server-only";
import { createHash } from "node:crypto";
import { RECOVERY_CANCEL_PATH, RECOVERY_CONFIRM_PATH } from "@/lib/customer-admin";
import { publicScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError, isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { cancelRecovery, confirmRecoveryEmail } from "@/server/repos/account-recoveries";
import { ipLimit, limitOrThrow } from "@/server/security/rate-limit";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { audit } from "@/server/services/audit";

/**
 * The account recovery links (P2-13 step D, plan §4 [3] [16]). Both are public pages whose link carries
 * `<recoveryId>.<token>` in the URL fragment (no server, log or Referer sees it); the page POSTs them as a form body
 * with an `Origin` check and a per-IP limit (fail closed). The definers decide (0072), comparing SHA-256 hashes:
 *   - `POST /api/account/recovery/confirm`: the NEW address confirms it is theirs (single use, 72 h);
 *   - `POST /api/account/recovery/cancel`: the OLD address stops an approved change during its hold.
 * Every answer is a 303 back to the page with a short result; "invalid" never says whether the request exists.
 */

export const RECOVERY_LINK_LIMIT = { max: 20, windowSec: 60 } as const;

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_FORM_BYTES = 1024;
const LINK_SCOPE = publicScope("P2-13: an account recovery link's token (confirm or cancel)");

export type RecoveryLinkResult = "confirmed" | "cancelled" | "invalid" | "limited" | "unavailable";

function backTo(path: string, result: RecoveryLinkResult): Response {
  const url = new URL(path, env().APP_URL);
  url.searchParams.set("result", result);
  return new Response(null, { status: 303, headers: { Location: url.toString(), ...NO_STORE } });
}

async function readForm(request: Request): Promise<URLSearchParams> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES)
    throw new AppError("PAYLOAD_TOO_LARGE");
  const text = await request.text();
  if (text.length > MAX_FORM_BYTES) throw new AppError("PAYLOAD_TOO_LARGE");
  return new URLSearchParams(text);
}

const sha256Hex = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

type LinkKind = "confirm" | "cancel";

/** One link route: same origin, per-IP limit, a well-formed id and token, then `act`. */
async function linkRoute(
  request: Request,
  kind: LinkKind,
  act: (recoveryId: string, tokenHash: string, ip: string) => Promise<RecoveryLinkResult>,
): Promise<Response> {
  const page = kind === "confirm" ? RECOVERY_CONFIRM_PATH : RECOVERY_CANCEL_PATH;
  try {
    assertSameOrigin(request);
    const ip = clientIp(request.headers);
    const perIp = ipLimit(`recovery-${kind}`, ip, RECOVERY_LINK_LIMIT);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const form = await readForm(request);
    const recoveryId = (form.get("recoveryId") ?? "").toLowerCase();
    const token = form.get("token") ?? "";
    if (!UUID.test(recoveryId) || !TOKEN.test(token)) return backTo(page, "invalid");
    return backTo(page, await act(recoveryId, sha256Hex(token), ip));
  } catch (err) {
    if (isAppError(err)) {
      if (err.code === "RATE_LIMITED") return backTo(page, "limited");
      if (err.code === "UNAVAILABLE") return backTo(page, "unavailable");
      if (err.code === "FORBIDDEN")
        return Response.json(
          { error: { code: err.code, message: err.message } },
          { status: 403, headers: NO_STORE },
        );
      return backTo(page, "invalid");
    }
    // Never the form: it holds the token.
    log().error({ err, route: kind }, "account recovery link failed");
    throw err;
  }
}

/** `POST /api/account/recovery/confirm`: the new address's link (form `recoveryId` + `token`). */
export function confirmRecoveryByLinkRoute(request: Request): Promise<Response> {
  return linkRoute(request, "confirm", (recoveryId, tokenHash, ip) =>
    transaction(LINK_SCOPE, async (tx) => {
      if (!(await confirmRecoveryEmail(LINK_SCOPE, tx, recoveryId, tokenHash))) return "invalid";
      await audit(tx, {
        actor: LINK_SCOPE,
        action: "customer.recovery_email_confirmed",
        entity: "account_recovery",
        entityId: recoveryId,
        ip,
      });
      return "confirmed";
    }),
  );
}

/** `POST /api/account/recovery/cancel`: the old address's link (form `recoveryId` + `token`). */
export function cancelRecoveryByLinkRoute(request: Request): Promise<Response> {
  return linkRoute(request, "cancel", (recoveryId, tokenHash, ip) =>
    transaction(LINK_SCOPE, async (tx) => {
      const r = await cancelRecovery(LINK_SCOPE, tx, recoveryId, tokenHash);
      if (r.outcome !== "cancelled") return "invalid";
      await audit(tx, {
        actor: LINK_SCOPE,
        action: "customer.recovery_cancel",
        entity: "user",
        entityId: r.userId,
        meta: { recoveryId, source: "old_email" },
        ip,
      });
      return "cancelled";
    }),
  );
}
