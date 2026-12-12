import "server-only";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { publishRealtime } from "@/server/realtime/publish";
import { recordConsentChange } from "@/server/repos/consents";
import {
  leaveOwnMembership,
  lockOwnCurrentMembership,
  setOwnMembershipMarketing,
  setOwnMembershipMuted,
} from "@/server/repos/memberships";
import { cancelOwnOpenRequests } from "@/server/repos/point-requests";
import { ownMembershipIdsAt, voidOwnLiveCodes } from "@/server/repos/redemptions";
import { CONSENT_OUTDATED } from "@/server/services/join";

/** Shown when the caller isn't a current member of the shop (never joined, left, or no such shop). */
export const NOT_A_MEMBER = "You're not a member of this shop.";
export const SHOP_NOT_SENDING_OFFERS = "This shop isn't sending offers on Moz Rewards right now.";

/**
 * "Leave shop" (PRODUCT §4, P1-09): allowed any time, no minimum membership. In the caller's transaction:
 * the membership is closed (progress frozen, ledger kept, shop hidden) and marketing consent is withdrawn with
 * a 'leave' consent row (C-54). Idempotent: leaving a shop already left changes nothing (`left: false`).
 *
 * Open points requests are cancelled first (C-68), while the membership is locked and still current, so the
 * shop's queue gets its `request_decided` hint (a customer may only hint shops it belongs to) and a request
 * sent at the same moment can't slip in after the cancel.
 *
 * Everything else that must end with the membership joins this transaction as its table arrives (CARRIED in
 * PROGRESS): live redeem codes voided while the rewards themselves stay (P1-16), live offer claim codes
 * voided (P3-06).
 */
export async function leaveShop(
  scope: CustomerScope,
  shopId: string,
  tx: Transaction,
): Promise<{ left: boolean }> {
  if (await lockOwnCurrentMembership(scope, shopId, tx)) {
    for (const requestId of await cancelOwnOpenRequests(scope, shopId, tx)) {
      await publishRealtime(
        scope,
        tx,
        [
          { kind: "shop", id: shopId },
          { kind: "user", id: scope.userId },
        ],
        { type: "request_decided", data: { requestId, shopId, outcome: "cancelled" } },
      );
    }
  }
  // C-70 (PRODUCT §4): leaving voids a live redeem code (a staff confirm then fails); rewards stay, with their
  // own validity, and show again on rejoin.
  await voidOwnLiveCodes(scope, await ownMembershipIdsAt(scope, shopId, tx), "left", tx);
  const outcome = await leaveOwnMembership(scope, shopId, tx);
  if (outcome.kind === "not-member") throw new AppError("NOT_FOUND", NOT_A_MEMBER);
  if (outcome.kind === "already-left") return { left: false };
  if (outcome.withdrewMarketing) {
    await recordConsentChange(
      scope,
      {
        membershipId: outcome.membershipId,
        shopId,
        optedIn: false,
        source: "leave",
        shopName: outcome.shopName,
      },
      tx,
    );
  }
  return { left: true };
}

/** "Mute notifications" (P1-09): immediate, idempotent; current members only. */
export async function setShopMuted(
  scope: CustomerScope,
  shopId: string,
  muted: boolean,
  tx: Transaction,
): Promise<{ muted: boolean }> {
  if (!(await setOwnMembershipMuted(scope, shopId, muted, tx)))
    throw new AppError("NOT_FOUND", NOT_A_MEMBER);
  return { muted };
}

/**
 * A shop's "offers and news" switch in the notification settings (P3-07; COMPLIANCE §3, MUST 15): the opt-in and its
 * consent record (source `settings`, the wording the switch shows) in the caller's transaction. Unchanged → nothing
 * written, so a double tap records nothing. Every sender checks it at send time (MUST 9).
 */
export async function setShopMarketing(
  scope: CustomerScope,
  shopId: string,
  optedIn: boolean,
  tx: Transaction,
  /**
   * fix-qa-1212 Customer 6: `prompt` when the one-tap "Get offers" card gave it: an opt-in only, bound to the wording
   * version the card showed (a stale one is CONFLICT, as join), and only for a live shop (the card shows for no other).
   */
  via: { source: "settings" } | { source: "prompt"; consentVersion: string } = {
    source: "settings",
  },
): Promise<{ optedIn: boolean; changed: boolean }> {
  const { source } = via;
  if (via.source === "prompt") {
    if (!optedIn) throw new AppError("VALIDATION", "The prompt only opts in.");
    if (via.consentVersion !== MARKETING_CONSENT_VERSION)
      throw new AppError("CONFLICT", CONSENT_OUTDATED);
  }
  const outcome = await setOwnMembershipMarketing(scope, shopId, optedIn, tx, {
    liveOnly: source === "prompt",
  });
  if (outcome.kind === "not-member") throw new AppError("NOT_FOUND", NOT_A_MEMBER);
  if (outcome.kind === "not-live") throw new AppError("FORBIDDEN", SHOP_NOT_SENDING_OFFERS);
  if (outcome.kind === "unchanged") return { optedIn, changed: false };
  await recordConsentChange(
    scope,
    {
      membershipId: outcome.membershipId,
      shopId,
      optedIn,
      source,
      shopName: outcome.shopName,
    },
    tx,
  );
  return { optedIn, changed: true };
}
