import "server-only";
import { newId } from "@/lib/id";
import type { NotificationPayload, NotificationType } from "@/server/notifications/types";

/**
 * One valid payload for every notification type (tests only). Typed over the whole registry, so a new type fails to
 * compile until it has a sample: the push canary and payload-size tests then cover it too (P3-07 MUST 12).
 */
export function sampleNotificationPayloads(shopId: string): {
  [T in NotificationType]: NotificationPayload<T>;
} {
  const soon = new Date(Date.now() + 7 * 86_400_000).toISOString();
  return {
    loyalty_change_notice: { shopId, version: 2, rewardsFrom: soon },
    request_expired: { shopId, requestId: newId(), requestedAt: soon },
    request_reminder: { shopId, requestId: newId(), requestedAt: soon },
    request_approved: {
      shopId,
      requestId: newId(),
      receiptId: newId(),
      receiptNumber: 41,
      gold: 120,
    },
    referral_bonus: { shopId, referralId: newId(), gold: 50 },
    request_rejected: { shopId, requestId: newId(), reason: "no_purchase" },
    request_awaiting_owner: { shopId, requestId: newId(), gold: 900 },
    award_reversed: {
      shopId,
      receiptId: newId(),
      receiptNumber: 41,
      gold: 120,
      shortfall: 0,
      reason: "mistake",
    },
    points_expiry_warning: { shopId, gold: 300, expiresAt: soon, daysBefore: 7 },
    reward_redeemed: { shopId, rewardId: newId(), redemptionId: newId() },
    redeem_codes_paused: { shopId, until: soon },
    plan_reminder: { shopId, expiresOn: soon.slice(0, 10), daysBefore: 7 },
    shop_status_changed: {
      shopId,
      status: "closed",
      effectiveOn: soon.slice(0, 10),
      redeemUntil: soon.slice(0, 10),
    },
    shop_closing: { shopId, redeemUntil: soon.slice(0, 10) },
    offer_claim_confirmed: { shopId, offerId: newId(), claimId: newId() },
    offer_removed: { shopId, offerId: newId() },
    announcement: {
      shopId,
      announcementId: newId(),
      offerId: newId(),
      title: "Live music on Friday",
      body: "Join us from 7pm for live jazz and half-price cakes.",
    },
    announcement_not_sent: { shopId, announcementId: newId() },
    offer_new: { shopId, offerId: newId() },
    private_offer: { shopId, offerId: newId() },
    birthday_offer: { shopId, offerId: newId() },
    winback_offer: { shopId, offerId: newId() },
    monthly_recap: { shopId, month: "2026-11" },
    offer_reminder: { shopId, offerId: newId(), endsAt: soon },
    happy_hour_started: { shopId, noticeId: newId(), percent: 200, until: "17:00", endsAt: soon },
    feedback_alert: { shopId, feedbackId: newId() },
    feedback_reply: { shopId, feedbackId: newId() },
    data_export_ready: { requestId: newId(), availableUntil: soon },
    account_recovery_pending: { recoveryId: newId(), changesAt: soon },
    account_recovery_alert: { recoveryId: newId(), event: "approved" },
    fraud_review: {
      shopId,
      receiptNumber: 41,
      message: "Please check the receipts approved on Friday evening.",
    },
    fraud_staff_suspended: { shopId },
    report_received: { reportId: newId(), kind: "listing" },
    report_decided: { reportId: newId(), kind: "listing", outcome: "removed" },
    moderation_notice: { actionId: newId(), action: "remove", kind: "listing", suspended: false },
    appeal_decided: { appealId: newId(), actionId: newId(), granted: true, restored: true },
    broadcast: {
      broadcastId: newId(),
      title: "Planned maintenance tonight",
      body: "The app may be slow from 10pm to 11pm.\nApprovals still work.",
    },
  };
}
