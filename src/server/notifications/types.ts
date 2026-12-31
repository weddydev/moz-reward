import "server-only";
import { z } from "zod";
import { ANNOUNCEMENT_LIMITS } from "@/lib/announcements";
import { BROADCAST_TEXT } from "@/lib/broadcast-text";
import { FRAUD_CONTACT_MESSAGE_MAX } from "@/lib/fraud/flags";
import { REPORT_KINDS } from "@/lib/moderation/policy";
import { MARKETING_CATEGORIES, type MarketingCategory } from "@/lib/notification-preferences";
import { codePoints } from "@/lib/offers/rules";
import { REVERSAL_REASONS } from "@/server/db/schema/ledger";
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/server/db/schema/notifications";
import { REJECT_REASONS } from "@/server/db/schema/requests";
import { EMAIL_TEMPLATE_IDS, type EmailTemplateId } from "@/server/emails/ids";

/**
 * Notification types (P1-10). Each type fixes its category, its channels and its payload schema (ids, dates and
 * enums only: a strict object, so personal data can't ride along). Later tasks add their types here; P3-07 adds
 * push, preferences and the inbox behind the same `notify()` interface.
 *
 * Email (P2-11): a type may name one registry template (src/server/emails; every template is on the email budget
 * list, ARCHITECTURE §10) and the audience its recipient must still belong to when the mail goes: the email job
 * re-checks that link to the payload's shop before it reads any address (C-89: the recipient id may come from a
 * tenant producer). Every P1 customer event (request expired, reversal, expiry warnings, programme change) is
 * in-app only. Marketing types (P3-06) go only through `notifyMarketing()` (consent, COMPLIANCE §3), never by email.
 */
export const EMAIL_AUDIENCES = ["shop_owners", "shop_team"] as const;
export type EmailAudience = (typeof EMAIL_AUDIENCES)[number];
export type NotificationEmail = { template: EmailTemplateId; audience: EmailAudience };

/**
 * C-126 (P2-05): the shop Settings switch that lets a shop-team notice also go by push (off: inbox and badge only).
 */
export const TEAM_PUSH_SETTINGS = [
  "notify_requests",
  "notify_owner_approvals",
  "notify_feedback",
] as const;
export type TeamPushSetting = (typeof TEAM_PUSH_SETTINGS)[number];

/**
 * The class table (P3-07; PRODUCT §9, COMPLIANCE §3, this file's header rule): every type is `transactional` (ignores
 * opt-in and categories; push respects mute, or for a shop team its Settings switch) or `marketing` (opted-in, unmuted
 * members, its global category on, the shop's plan allowing marketing; never email). A marketing type names its
 * category (DECISIONS 4 Dec "P3 brief review" (5)); a team notice names its Settings switch. `defineNotificationType`
 * refuses a type that doesn't fit, so an unclassed kind can't be added.
 */
export type NotificationTypeDef<S extends z.ZodType = z.ZodType> = {
  category: NotificationCategory;
  /** Marketing only: the customer's global category that must be on. */
  marketingCategory: MarketingCategory | null;
  /** Transactional shop-team notices only: the shop Settings switch their push follows (C-126). */
  teamPush: TeamPushSetting | null;
  /** The email template and its audience, or null for in-app only. */
  email: NotificationEmail | null;
  payload: S;
};

export function defineNotificationType<S extends z.ZodType>(def: {
  category: NotificationCategory;
  marketingCategory?: MarketingCategory;
  teamPush?: TeamPushSetting;
  email?: NotificationEmail | null;
  payload: S;
}): NotificationTypeDef<S> {
  if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(def.category)) {
    throw new Error(`Notification class "${def.category}" is neither transactional nor marketing`);
  }
  const marketingCategory = def.marketingCategory ?? null;
  if ((def.category === "marketing") !== (marketingCategory !== null)) {
    throw new Error(
      "A marketing notification names its category, and only marketing does (PRODUCT §9)",
    );
  }
  if (
    marketingCategory !== null &&
    !(MARKETING_CATEGORIES as readonly string[]).includes(marketingCategory)
  ) {
    throw new Error(`Marketing category "${marketingCategory}" is unknown`);
  }
  const teamPush = def.teamPush ?? null;
  if (teamPush !== null && def.category !== "transactional") {
    throw new Error("Only a transactional shop-team notice follows a team push setting");
  }
  const email = def.email ?? null;
  if (email !== null) {
    if (!(EMAIL_TEMPLATE_IDS as readonly string[]).includes(email.template)) {
      throw new Error(
        `Notification email "${email.template}" is not a template on the email budget list (ARCHITECTURE §10)`,
      );
    }
    if (!(EMAIL_AUDIENCES as readonly string[]).includes(email.audience)) {
      throw new Error(`Notification email audience "${email.audience}" is unknown`);
    }
  }
  if (def.category === "marketing" && email !== null) {
    throw new Error("Marketing is never emailed (COMPLIANCE §3)");
  }
  return { category: def.category, marketingCategory, teamPush, email, payload: def.payload };
}

const id = z.uuid();
/** A shop's own text (P3-08): 1..max characters as the database counts them (code points). */
const shopText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 2)
    .refine((s) => codePoints(s) <= max, { message: `At most ${String(max)} characters` });

export const NOTIFICATION_TYPES = {
  /**
   * C-58 (PRODUCT §6): a shop changed its rewards or milestones; the new ones apply from `rewardsFrom` (14 days'
   * notice). One per member per programme version.
   */
  loyalty_change_notice: defineNotificationType({
    category: "transactional",
    payload: z
      .object({ shopId: id, version: z.number().int().min(1), rewardsFrom: z.iso.datetime() })
      .strict(),
  }),
  /** P1-11 (PRODUCT §19): the customer's points request ran out after 24 h without a decision. */
  request_expired: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, requestId: id, requestedAt: z.iso.datetime() }).strict(),
  }),
  /** P1-11: to the shop's team, once, when a request has waited 30 min (PRODUCT §19 "shop reminder"). */
  request_reminder: defineNotificationType({
    category: "transactional",
    teamPush: "notify_requests",
    payload: z.object({ shopId: id, requestId: id, requestedAt: z.iso.datetime() }).strict(),
  }),
  /** P1-12 (PRODUCT §5, §9): to the customer, their request was approved (gold and receipt number). */
  request_approved: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        shopId: id,
        requestId: id,
        receiptId: id,
        receiptNumber: z.number().int().min(1),
        gold: z.number().int().min(1),
        /** P3-11: the friend's referral bonus paid with this approval (absent when none). */
        referralGold: z.number().int().min(1).optional(),
      })
      .strict(),
  }),
  /**
   * P3-11 (PRODUCT §10): to the referrer, a friend they invited had their first visit approved and the shop paid them
   * the referral bonus (only when it paid: a capped or left referrer hears nothing).
   */
  referral_bonus: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, referralId: id, gold: z.number().int().min(1) }).strict(),
  }),
  /** P1-12: to the customer, their request was rejected (the preset reason only; the note stays with the shop). */
  request_rejected: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, requestId: id, reason: z.enum(REJECT_REASONS) }).strict(),
  }),
  /** P1-12: to the shop's owners, a staff member's over-limit award waits for them (push from P3-07). */
  request_awaiting_owner: defineNotificationType({
    category: "transactional",
    teamPush: "notify_owner_approvals",
    payload: z.object({ shopId: id, requestId: id, gold: z.number().int().min(1) }).strict(),
  }),
  /** P1-12 (PRODUCT §5 "Reversal"): to the customer, an award was reversed; any shortfall offsets future gold. */
  award_reversed: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        shopId: id,
        receiptId: id,
        receiptNumber: z.number().int().min(1),
        gold: z.number().int().min(1),
        shortfall: z.number().int().min(0),
        reason: z.enum(REVERSAL_REASONS),
      })
      .strict(),
  }),
  /**
   * P1-13 (PRODUCT §6): to the customer, their current-ingot gold at a shop expires on `expiresAt` (warnings 30
   * and 7 days before, each once; in-app now, push from P3-07).
   */
  points_expiry_warning: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        shopId: id,
        gold: z.number().int().min(1),
        expiresAt: z.iso.datetime(),
        daysBefore: z.union([z.literal(30), z.literal(7)]),
      })
      .strict(),
  }),
  /** P1-16 (PRODUCT §6, §9 transactional "redeem"): to the customer, the shop confirmed their reward. */
  reward_redeemed: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, rewardId: id, redemptionId: id }).strict(),
  }),
  /**
   * P1-16 (SECURITY §6): to the shop's owners, once per 24 h, too many wrong redeem codes were tried at the shop,
   * so confirming codes is paused until `until`.
   */
  redeem_codes_paused: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, until: z.iso.datetime() }).strict(),
  }),
  /**
   * PRODUCT §15 / P2-10: to the shop's owners, the plan ends on `expiresOn` (14, 7 and 1 day before, each once):
   * in-app + the "plan-reminder" email (shed first near the email cap; the dashboard banner still shows).
   */
  plan_reminder: defineNotificationType({
    category: "transactional",
    email: { template: "plan-reminder", audience: "shop_owners" },
    payload: z
      .object({
        shopId: id,
        expiresOn: z.iso.date(),
        daysBefore: z.union([z.literal(14), z.literal(7), z.literal(1)]),
      })
      .strict(),
  }),
  /**
   * P2-12 (PRODUCT §15–16): to the shop's active owners, an admin suspended, restored or closed the shop: in-app +
   * the "shop-status-changed" email. Written by the admin's action (admin scope, RLS
   * `notifications_admin_shop_notice`). The admin's reason stays in the audit log and the suspension history.
   */
  shop_status_changed: defineNotificationType({
    category: "transactional",
    email: { template: "shop-status-changed", audience: "shop_owners" },
    payload: z
      .object({
        shopId: id,
        status: z.enum(["suspended", "restored", "closed"]),
        effectiveOn: z.iso.date(),
        /** Closed: the last day (on the shop's own calendar) customers can still redeem there (PRODUCT §15: 30 days). */
        redeemUntil: z.iso.date().nullable(),
      })
      .strict(),
  }),
  /**
   * P2-12 (PRODUCT §15, §19 "shop closes"): to each current member, the shop has closed; rewards there still
   * redeem until `redeemUntil` (in-app; push joins in P3-07). Once per member (dedupe `shop-closing:<shop>`).
   */
  shop_closing: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, redeemUntil: z.iso.date() }).strict(),
  }),
  /** P3-06 (PRODUCT §8): to the customer, the shop confirmed their claimed offer. */
  offer_claim_confirmed: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, offerId: id, claimId: id }).strict(),
  }),
  /** P3-06 (PRODUCT §16): to the shop's owners, the platform removed an offer (the reason is on the offer). */
  offer_removed: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, offerId: id }).strict(),
  }),
  /** P3-06 (PRODUCT §8): a shop sent this member a private offer (Accept or Skip). */
  private_offer: defineNotificationType({
    category: "marketing",
    marketingCategory: "offers",
    payload: z.object({ shopId: id, offerId: id }).strict(),
  }),
  /**
   * P3-07 (P3-10 suggestions, DECISIONS 4 Dec "P3 brief review" (5)): a shop sent this member the birthday or win-back
   * offer it was suggested; a private offer in all but its category ("rewards", not "offers").
   */
  birthday_offer: defineNotificationType({
    category: "marketing",
    marketingCategory: "rewards",
    payload: z.object({ shopId: id, offerId: id }).strict(),
  }),
  winback_offer: defineNotificationType({
    category: "marketing",
    marketingCategory: "rewards",
    payload: z.object({ shopId: id, offerId: id }).strict(),
  }),
  /**
   * P3-12 (PRODUCT §10 "Monthly recap"): the customer's recap of last UK month is ready on Me (category "rewards",
   * DECISIONS 4 Dec). Sent from one shop they visited that month whose membership accepts marketing (the favourite
   * first); the numbers stay on the recap row, the payload names only the shop and the month.
   */
  monthly_recap: defineNotificationType({
    category: "marketing",
    marketingCategory: "rewards",
    payload: z.object({ shopId: id, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict(),
  }),
  /**
   * P3-08 (PRODUCT §9, §14): a shop's announcement to its opted-in members (category "offers", DECISIONS 4 Dec "P3 brief
   * review" (5)). The one type whose payload carries free text: the shop's own broadcast title and body, the same for
   * every recipient (no personal data; control characters are stripped before display). `offerId` only while the
   * linked offer was live at the send.
   */
  announcement: defineNotificationType({
    category: "marketing",
    marketingCategory: "offers",
    payload: z
      .object({
        shopId: id,
        announcementId: id,
        offerId: id.optional(),
        title: shopText(ANNOUNCEMENT_LIMITS.title),
        body: shopText(ANNOUNCEMENT_LIMITS.body),
      })
      .strict(),
  }),
  /**
   * P3-08 (C-141): to the shop's owners, a scheduled announcement wasn't sent because the shop's plan no longer allowed
   * it at the send time (its slot is freed). In-app and push; never email.
   */
  announcement_not_sent: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, announcementId: id }).strict(),
  }),
  /**
   * P3-08 step B (P3-04 `notify`): a shop's new offer, to its opted-in members (a segment offer: those in the segment
   * at the send), sent through the shop's notice cap when the offer starts. Category "offers".
   */
  offer_new: defineNotificationType({
    category: "marketing",
    marketingCategory: "offers",
    payload: z.object({ shopId: id, offerId: id }).strict(),
  }),
  /**
   * P3-09 (PRODUCT §10 "Optional push at start"): a shop's happy hour has started, to its opted-in members (category
   * "offers"), through the shop's notice cap. `endsAt` is the window's end: a push held past it (quiet hours) is dropped,
   * and its TTL never outlives it; `until` is the end as the shop set it ("HH:MM", on the window's clock), `percent` the multiplier.
   */
  happy_hour_started: defineNotificationType({
    category: "marketing",
    marketingCategory: "offers",
    payload: z
      .object({
        shopId: id,
        noticeId: id,
        percent: z.union([z.literal(150), z.literal(200), z.literal(300)]),
        until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        endsAt: z.iso.datetime(),
      })
      .strict(),
  }),
  /** P3-06 (PRODUCT §8): a saved offer ends soon. */
  offer_reminder: defineNotificationType({
    category: "marketing",
    marketingCategory: "reminders",
    payload: z.object({ shopId: id, offerId: id, endsAt: z.iso.datetime() }).strict(),
  }),
  /** P3-03 (PRODUCT §7): to the shop's team, a customer left 1 or 2 stars privately (the rating stays on the row). */
  feedback_alert: defineNotificationType({
    category: "transactional",
    teamPush: "notify_feedback",
    payload: z.object({ shopId: id, feedbackId: id }).strict(),
  }),
  /** P3-03 (PRODUCT §7): to the customer, the shop replied to their private feedback (the text stays on the reply). */
  feedback_reply: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id, feedbackId: id }).strict(),
  }),
  /**
   * P2-13 (PRODUCT §17, plan §5 [10]): to the customer, the copy of their data is ready to download from Me until
   * `availableUntil` (in-app; the emailed link is its own mail, `email:data-export-ready`, which mints the token).
   * Once per request (dedupe `dsar-ready:<request>`).
   */
  data_export_ready: defineNotificationType({
    category: "transactional",
    payload: z.object({ requestId: id, availableUntil: z.iso.datetime() }).strict(),
  }),
  /**
   * P2-13 (PRODUCT §16, plan §4 [8]): to the customer, two admins approved moving their account to a new login
   * email on `changesAt`; Me shows a Cancel button (the old address got the cancel link by email). Once per request
   * (dedupe `recovery-approved:<request>`). Written by the approval's worker job.
   */
  account_recovery_pending: defineNotificationType({
    category: "transactional",
    payload: z.object({ recoveryId: id, changesAt: z.iso.datetime() }).strict(),
  }),
  /**
   * P2-13 (plan §4 [7]): to every active admin owner, an account recovery was approved, completed or failed (the
   * page names the request; no address rides along). Once per request and event.
   */
  account_recovery_alert: defineNotificationType({
    category: "transactional",
    payload: z
      .object({ recoveryId: id, event: z.enum(["approved", "completed", "failed"]) })
      .strict(),
  }),
  /**
   * P4-08 (plan §4 "Contact shop", design check M10): to the shop's active owners, the Moz Rewards team's message about
   * a points review: the admin's plain text (≤ 500, no customer names: the dialog says so) and the receipt number when
   * the flag is about one. Shown in the inbox only: the push body is generic, so the text never reaches a lock screen.
   * Written by the monitor's worker (one per flag, dedupe `fraud-contact:<flag>`); no email (budget).
   */
  fraud_review: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        shopId: id,
        receiptNumber: z.number().int().min(1).nullable(),
        message: shopText(FRAUD_CONTACT_MESSAGE_MAX),
      })
      .strict(),
  }),
  /**
   * P4-08 (plan §4 "Suspend staff"): to the shop's active owners, Moz Rewards suspended a team member's access after a
   * points review (ids only; the Team page shows who). Written by the monitor's worker, once per flag.
   */
  fraud_staff_suspended: defineNotificationType({
    category: "transactional",
    payload: z.object({ shopId: id }).strict(),
  }),
  /**
   * P4-04 (D7, plan §5): to the reporter at once, their report was received and is reviewed within 48 hours. Written
   * in the report's own transaction by the reporter's scope (RLS `notifications_report_received`): inbox only, no push.
   * A feedback report's row names the reporting team's shop.
   */
  report_received: defineNotificationType({
    category: "transactional",
    payload: z.object({ reportId: id, kind: z.enum(REPORT_KINDS) }).strict(),
  }),
  /**
   * P4-04 (plan §6): to each reporter, the item they reported was decided: taken down (`removed`), another action
   * (`actioned`: a warning or suspension) or no breach. Never names the moderator or the other reporters.
   */
  report_decided: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        reportId: id,
        kind: z.enum(REPORT_KINDS),
        outcome: z.enum(["removed", "actioned", "no_breach"]),
      })
      .strict(),
  }),
  /**
   * P4-04 (plan §4.3, §6): to the seller, a moderator removed their listing, warned or suspended them; the reason is read
   * on the appeal page (`moderation_own_actions`), never carried here. `suspended`: the 3rd strike suspended them too.
   */
  moderation_notice: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        actionId: id,
        action: z.enum(["remove", "warn", "suspend"]),
        kind: z.enum(["listing", "seller"]),
        suspended: z.boolean(),
      })
      .strict(),
  }),
  /**
   * P4-09 (PRODUCT §16; plan §2 decision 7): an admin owner's platform broadcast to every active shop's team (owners and
   * staff), sent by the broadcast job (`src/server/services/broadcasts.ts`). In-app and push, never email (email
   * budget, ARCHITECTURE §10). The same plain text for every recipient (no personal data; no link-like text, refused at
   * compose and by the database's CHECKs); the shop isn't named (`shopId` null: one notice per person across shops).
   */
  broadcast: defineNotificationType({
    category: "transactional",
    email: null,
    payload: z
      .object({
        broadcastId: id,
        title: shopText(BROADCAST_TEXT.title),
        body: shopText(BROADCAST_TEXT.body),
      })
      .strict(),
  }),
  /**
   * P4-04 (plan §6): to the seller, their appeal was granted (strike gone; `restored`: the listing is live) or denied.
   * P4-10: `atLimit` (only when true): granted, but the removed listing stays down at the 3-live-listings limit.
   */
  appeal_decided: defineNotificationType({
    category: "transactional",
    payload: z
      .object({
        appealId: id,
        actionId: id,
        granted: z.boolean(),
        restored: z.boolean(),
        atLimit: z.literal(true).optional(),
      })
      .strict(),
  }),
} as const satisfies Record<string, NotificationTypeDef>;

/** The marketing types: `notifyMarketing()` only (a unit test keeps this equal to the categories above). */
export const MARKETING_TYPES = [
  "announcement",
  "offer_new",
  "private_offer",
  "birthday_offer",
  "winback_offer",
  "offer_reminder",
  "happy_hour_started",
  "monthly_recap",
] as const satisfies readonly NotificationType[];
export type MarketingType = (typeof MARKETING_TYPES)[number];

/** The types an admin's action may write (RLS `notifications_admin_shop_notice`, 0059; `…_offer_notice`, 0068). */
export const ADMIN_NOTICE_TYPES = [
  "shop_status_changed",
  "shop_closing",
  "offer_removed",
] as const satisfies readonly NotificationType[];

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export type NotificationPayload<T extends NotificationType> = z.input<
  (typeof NOTIFICATION_TYPES)[T]["payload"]
>;
