import "server-only";
import { accountSignInBlock } from "@/server/auth/account-state";
import { ownerScopeForUnsubscribe } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction, withScope } from "@/server/repos/_base";
import {
  lockWeeklyEmailShop,
  readWeeklyEmailShopName,
  updateShopSettings,
} from "@/server/repos/shop-settings";
import { ipLimit, limitOrThrow } from "@/server/security/rate-limit";
import {
  UNSUBSCRIBE_CLOCK_SKEW_SEC,
  type VerifiedUnsubscribe,
  verifyUnsubscribeToken,
} from "@/server/security/unsubscribe-token";
import { audit } from "./audit";
import { invalidateShopLanding } from "./shop-landing";

/**
 * The weekly owner email's one-click unsubscribe (plan `docs/plans/weekly-unsubscribe.md` §4–§5), shared by the RFC 8058
 * endpoint (`POST /api/email/weekly-unsubscribe`) and the confirm page's button (a Server Action). The signed token is
 * the only authority: no session is read, and a signed-in visitor acts as the token's owner, never as themselves.
 *
 * Order: HMAC check first (no I/O); a bad token counts against a per-IP limit, a good one against a per-shop limit
 * (both fail closed: 503 when Redis is down). Then the account must not be blocked or erased, and in one transaction
 * under RLS the owner's live role is re-checked, the shop row locked, and only `weekly_email` turned off with its
 * audit row. Already off: nothing written. Turning it back on is only the Settings toggle. The plan gate does not
 * apply: opting out must work on a restricted (read-only) shop too (COMPLIANCE §3).
 *
 * A token minted before the owner last turned the email back on (`shops.weekly_email_enabled_at`, kept by the
 * database) is refused like any invalid one, so a leaked old mail can't keep turning it off (P3-14). The allowance is
 * the clock skew between the minting worker and the database, nothing more.
 *
 * Logs carry the shop id only, never the token or the user id.
 */

export const WEEKLY_UNSUBSCRIBE_LIMITS = {
  /** Bad or expired tokens, per client IP (guessing is hopeless with a 256-bit MAC; this caps the noise). */
  invalidPerIp: { max: 20, windowSec: 60 },
  /**
   * Valid tokens, per shop and mail (a mailbox provider may retry; an owner may click twice). Keyed by the token's issue
   * time too, so replays of an older mail's token (dead after a re-enable) can't hold this week's link at 429 (P3-14
   * security review L1); only mailed tokens carry a valid MAC, so the buckets stay one per mail.
   */
  perShop: { max: 20, windowSec: 3600 },
} as const;

/**
 * "done": off now (or already off). "invalid": bad, expired, older than the last re-enable, ex-owner, blocked or erased
 * — one answer, no oracle.
 */
export type WeeklyUnsubscribeOutcome = "done" | "invalid";

/** True when the token was minted before the email was last turned back on (beyond the clock skew). */
const predatesReEnable = (verified: VerifiedUnsubscribe, enabledAt: Date | null): boolean =>
  enabledAt !== null &&
  verified.issuedAtSec < Math.floor(enabledAt.getTime() / 1000) - UNSUBSCRIBE_CLOCK_SKEW_SEC;

async function unsubscribeWeeklyEmail(
  verified: VerifiedUnsubscribe,
  ip: string,
): Promise<WeeklyUnsubscribeOutcome> {
  if ((await accountSignInBlock(verified.userId)) !== null) return "invalid";
  const owner = ownerScopeForUnsubscribe(verified);
  const result = await transaction(owner, async (tx) => {
    const shop = await lockWeeklyEmailShop(owner, tx);
    if (shop?.liveRole !== "owner" || predatesReEnable(verified, shop.weeklyEmailEnabledAt)) {
      return null;
    }
    if (!shop.weeklyEmail) return { shopCode: shop.shopCode, changed: false };
    await updateShopSettings(owner, { weeklyEmail: false }, tx);
    await audit(tx, {
      actor: owner,
      action: "shop.settings.notifications",
      entity: "shops",
      entityId: verified.shopId,
      // "weeklySummary", not "weeklyEmail": the audit scrubber blanks any key that mentions an email.
      meta: { weeklySummary: false, via: "one-click" },
      ip,
    });
    return { shopCode: shop.shopCode, changed: true };
  });
  if (!result) {
    log().info(
      { shopId: verified.shopId },
      "weekly email unsubscribe refused: not an owner now, or the token predates the last re-enable",
    );
    return "invalid";
  }
  if (result.changed) {
    await invalidateShopLanding(result.shopCode);
    log().info({ shopId: verified.shopId }, "weekly email turned off by one-click unsubscribe");
  }
  return "done";
}

/**
 * Verifies `token`, applies the limits, then turns the shop's weekly email off. Throws AppError RATE_LIMITED (429) or
 * UNAVAILABLE (503, limiter down) from the limits; everything else is an outcome.
 */
export async function weeklyUnsubscribeByToken(
  token: unknown,
  ip: string,
  now: Date = new Date(),
): Promise<WeeklyUnsubscribeOutcome> {
  const verified = verifyUnsubscribeToken(token, now);
  if (!verified) {
    const perIp = ipLimit("weekly-unsubscribe-invalid", ip, WEEKLY_UNSUBSCRIBE_LIMITS.invalidPerIp);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    return "invalid";
  }
  await limitOrThrow({
    key: `weekly-unsubscribe:shop:${verified.shopId}:${String(verified.issuedAtSec)}`,
    ...WEEKLY_UNSUBSCRIBE_LIMITS.perShop,
    onError: "closed",
  });
  return unsubscribeWeeklyEmail(verified, ip);
}

/**
 * The shop name for the confirm page as the email names it (trading name, else the legal name; never the owner's name
 * or address), or null when invalid.
 */
export async function weeklyUnsubscribePreview(
  token: unknown,
  now: Date = new Date(),
): Promise<{ shopName: string; stopped: boolean } | null> {
  const verified = verifyUnsubscribeToken(token, now);
  if (!verified) return null;
  if ((await accountSignInBlock(verified.userId)) !== null) return null;
  const owner = ownerScopeForUnsubscribe(verified);
  const shop = await withScope(owner, (q) => readWeeklyEmailShopName(owner, q));
  if (shop === null || predatesReEnable(verified, shop.weeklyEmailEnabledAt)) return null;
  // `stopped`: already off (this link's earlier press, or Settings), so a reload after Done doesn't ask again (QA Q6).
  return { shopName: shop.name, stopped: !shop.weeklyEmail };
}
