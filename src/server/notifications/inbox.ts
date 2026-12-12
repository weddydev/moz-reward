import "server-only";
import type { InboxFilter, InboxGroup } from "@/lib/notification-inbox";
import type { NotificationType } from "./types";

/**
 * Which inbox chip each notice type sits under (P3-07; reference m13/d13: All, Offers, Rewards, Shops). A mapped type
 * over the registry, so a new type doesn't compile until it has a place; null = only under All (account notices from
 * Moz Rewards itself). Filters are this enum and nothing else (security design MUST 14).
 */
export const INBOX_GROUP: { readonly [T in NotificationType]: InboxGroup | null } = {
  announcement: "shops",
  announcement_not_sent: "shops",
  offer_new: "offers",
  private_offer: "offers",
  offer_reminder: "offers",
  happy_hour_started: "offers",
  offer_claim_confirmed: "offers",
  request_approved: "rewards",
  referral_bonus: "rewards",
  reward_redeemed: "rewards",
  points_expiry_warning: "rewards",
  award_reversed: "rewards",
  birthday_offer: "rewards",
  winback_offer: "rewards",
  monthly_recap: "rewards",
  loyalty_change_notice: "shops",
  request_expired: "shops",
  request_rejected: "shops",
  shop_closing: "shops",
  feedback_reply: "shops",
  request_reminder: "shops",
  request_awaiting_owner: "shops",
  redeem_codes_paused: "shops",
  plan_reminder: "shops",
  shop_status_changed: "shops",
  offer_removed: "shops",
  fraud_review: "shops",
  fraud_staff_suspended: "shops",
  feedback_alert: "shops",
  data_export_ready: null,
  account_recovery_pending: null,
  account_recovery_alert: null,
  report_received: null,
  report_decided: null,
  moderation_notice: null,
  appeal_decided: null,
  // P4-09: from Moz Rewards itself, about no one shop (decision 7: under "All" only).
  broadcast: null,
};

export function inboxGroupOf(type: string): InboxGroup | null {
  return Object.hasOwn(INBOX_GROUP, type) ? INBOX_GROUP[type as NotificationType] : null;
}

/** The types a filter shows; null = every row (All). */
export function inboxTypesFor(filter: InboxFilter): NotificationType[] | null {
  if (filter === "all") return null;
  return (Object.keys(INBOX_GROUP) as NotificationType[]).filter((t) => INBOX_GROUP[t] === filter);
}
