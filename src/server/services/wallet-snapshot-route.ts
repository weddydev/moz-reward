import "server-only";
import { walletSnapshot } from "@/lib/wallet-snapshot";
import { requireCustomer } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { ownMemberCard } from "@/server/repos/profiles";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { cardOwnerTag } from "./member-qr";
import { loadWallet } from "./wallet";

/**
 * `GET /api/me/wallet-snapshot` (P5-02): the caller's own Wallet for the offline page. Never stored by any HTTP cache;
 * the service worker keeps one copy (public/sw.js). The same shape of limits as the member card's route: they fail
 * open, since the answer is only the caller's own data.
 */
export const WALLET_SNAPSHOT_LIMITS = {
  ip: { max: 240, windowSec: 3600 },
  user: { max: 120, windowSec: 3600 },
} as const;

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

const error = (
  status: number,
  code: string,
  message: string,
  extra: Record<string, string> = {},
): Response =>
  Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...extra } });

export async function walletSnapshotResponse(
  request: Request,
  now = Date.now(),
): Promise<Response> {
  try {
    const ip = ipLimit("wallet-snapshot", clientIp(request.headers), WALLET_SNAPSHOT_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const scope = await requireCustomer(await currentPrincipal());
    const perUser = await limit({
      key: userKey("wallet-snapshot", scope.userId),
      ...WALLET_SNAPSHOT_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);
    if (!(await ownMemberCard(scope))) {
      return error(404, "NOT_FOUND", "You don't have a Wallet yet.");
    }
    const view = await loadWallet(scope, new Date(now));
    return Response.json(walletSnapshot(view, cardOwnerTag(scope.userId), now), {
      status: 200,
      headers: NO_STORE,
    });
  } catch (err) {
    if (isAppError(err)) {
      const retry = err.retryAfterSec ? { "Retry-After": String(err.retryAfterSec) } : {};
      return error(err.status, err.code, err.message, retry);
    }
    throw err;
  }
}
