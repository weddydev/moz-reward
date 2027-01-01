import "server-only";
import { createHash } from "node:crypto";
import { broadcastPushBody } from "@/lib/broadcast-text";
import { formatDate, formatIsoDay, formatMonthYear, formatTime } from "@/lib/format-date";
import { multiplierLabel, timeLabel } from "@/lib/loyalty/happy-hour";
import {
  appealDecidedText,
  appealPath,
  REPORT_ACKNOWLEDGEMENT,
  reportDecidedText,
  sellerNoticeText,
  sellerNoticeTitle,
} from "@/lib/moderation/notices";
import { requestDeclinedText } from "@/lib/request-declined";
import { NOTIFICATION_TYPES, type NotificationType } from "./types";
import type { z } from "zod";

/**
 * The push message (P3-07, security design MUST 12; PRODUCT §9). Built only from the type registry: each type's
 * title, body and path come from its own function below (a type without one doesn't compile), fed with the
 * notification's validated payload (ids, dates, enums) and the shop's public name. Nothing about the person rides
 * along: no name, email, phone, member ID or token (canary test over every type). The `feedback_reply` body is
 * generic: the shop's free text can name the customer and lock screens show it, so the reply stays in the inbox.
 *
 * The message is `{ v, id, title, body, path }`, at most 3,072 bytes of UTF-8 so the encrypted record stays under
 * 4 KB; the body (then the title) is cut by grapheme to fit. `path` must be same-origin: it starts with one `/`
 * (never `//` or `/\`) and resolves to the app's origin, else it becomes `/notifications`.
 */
export const PUSH_PAYLOAD_MAX_BYTES = 3_072;
export const PUSH_FALLBACK_PATH = "/notifications";
const TITLE_MAX = 60;
const BODY_MAX = 180;

/** `country`: the shop's, whose clock the copy's dates and times are on (none: the UK). */
export type PushContext = { shopName: string | null; country?: string | undefined };
export type PushContent = { title: string; body: string; path: string };
type Copy<T extends NotificationType> = (
  p: z.output<(typeof NOTIFICATION_TYPES)[T]["payload"]>,
  c: PushContext,
) => PushContent;

const shop = (c: PushContext): string => c.shopName ?? "Your shop";
const at = (c: PushContext): string => (c.shopName ? ` at ${c.shopName}` : "");
const day = (iso: string, c?: PushContext): string => formatDate(new Date(iso), c?.country);
/** The window's end: as the UK shop set it, else that instant on the shop's clock (windows saved before IC-3 run on UK time). */
const happyHourEnd = (p: { until: string; endsAt: string }, c: PushContext): string =>
  c.country === undefined || c.country === "GB"
    ? p.until
    : formatTime(new Date(p.endsAt), c.country);
/** Line breaks in a shop's text become spaces (a lock screen shows one paragraph; the strip below would join words). */
const oneLine = (s: string): string => s.replace(/\s*[\r\n]+\s*/g, " ").trim();
const gold = (n: number): string => `${n.toLocaleString("en-GB")} gold`;

const PUSH_COPY: { [T in NotificationType]: Copy<T> } = {
  loyalty_change_notice: (p, c) => ({
    title: "Rewards are changing",
    body: `${shop(c)} is updating its rewards from ${day(p.rewardsFrom, c)}.`,
    path: `/shops/${p.shopId}`,
  }),
  request_expired: (p, c) => ({
    title: "Request expired",
    body: `Your points request${at(c)} wasn't answered in time.`,
    path: `/shops/${p.shopId}`,
  }),
  request_reminder: () => ({
    title: "Request waiting",
    body: "A points request has been waiting for 30 minutes.",
    path: "/dashboard/requests",
  }),
  // P3-11: a friend's first approved visit also names the referral bonus that came with it.
  request_approved: (p, c) => ({
    title: "Points added",
    body: p.referralGold
      ? `${shop(c)} added ${gold(p.gold)}, plus ${gold(p.referralGold)} for joining with a friend's invite.`
      : `${shop(c)} added ${gold(p.gold)}.`,
    path: `/shops/${p.shopId}`,
  }),
  referral_bonus: (p, c) => ({
    title: "Friend bonus",
    body: `A friend you invited made their first visit${at(c)}. You got ${gold(p.gold)}.`,
    path: `/shops/${p.shopId}`,
  }),
  request_rejected: (p, c) => ({
    title: "Request declined",
    body: requestDeclinedText(shop(c)),
    path: `/shops/${p.shopId}`,
  }),
  request_awaiting_owner: (p) => ({
    title: "Approval needed",
    body: `An award of ${gold(p.gold)} is waiting for you.`,
    path: "/dashboard/requests",
  }),
  award_reversed: (p, c) => ({
    title: "Award reversed",
    body: `${shop(c)} reversed an award of ${gold(p.gold)}.`,
    path: `/shops/${p.shopId}`,
  }),
  points_expiry_warning: (p, c) => ({
    title: "Gold expiring soon",
    body: `${gold(p.gold)}${at(c)} expires on ${day(p.expiresAt, c)}.`,
    path: `/shops/${p.shopId}`,
  }),
  reward_redeemed: (p, c) => ({
    title: "Reward redeemed",
    body: `${shop(c)} confirmed your reward.`,
    path: `/shops/${p.shopId}`,
  }),
  redeem_codes_paused: (p, c) => ({
    title: "Redeem codes paused",
    body: `Too many wrong codes were tried. Codes are paused until ${formatTime(new Date(p.until), c.country)}.`,
    path: "/dashboard",
  }),
  plan_reminder: (p) => ({
    title: "Your plan is ending",
    body: `Your plan ends on ${formatIsoDay(p.expiresOn)}.`,
    path: "/dashboard",
  }),
  shop_status_changed: (p) => ({
    title:
      p.status === "suspended"
        ? "Shop suspended"
        : p.status === "restored"
          ? "Shop restored"
          : "Shop closed",
    body: `From ${formatIsoDay(p.effectiveOn)}. Open your dashboard for details.`,
    path: "/dashboard",
  }),
  shop_closing: (p, c) => ({
    title: `${shop(c)} has closed`,
    body: `You can still redeem your rewards there until ${formatIsoDay(p.redeemUntil)}.`,
    path: `/shops/${p.shopId}`,
  }),
  offer_claim_confirmed: (p, c) => ({
    title: "Offer confirmed",
    body: `${shop(c)} confirmed your offer.`,
    path: `/offers/${p.offerId}`,
  }),
  offer_removed: (p) => ({
    title: "Offer removed",
    body: "Moz Rewards removed one of your offers.",
    path: `/dashboard/offers/${p.offerId}`,
  }),
  // P3-08: the shop's own words (control and format characters stripped below); the shop names itself in the body.
  announcement: (p, c) => ({
    title: oneLine(p.title),
    body: `${shop(c)}: ${oneLine(p.body)}`,
    path: p.offerId ? `/offers/${p.offerId}` : `/shops/${p.shopId}`,
  }),
  announcement_not_sent: () => ({
    title: "Announcement not sent",
    body: "A scheduled announcement wasn't sent: your plan doesn't allow announcements right now.",
    path: "/dashboard/announcements",
  }),
  offer_new: (p, c) => ({
    title: "New offer",
    body: `${shop(c)} has a new offer for you.`,
    path: `/offers/${p.offerId}`,
  }),
  private_offer: (p, c) => ({
    title: "An offer for you",
    body: `${shop(c)} sent you a private offer.`,
    path: `/offers/${p.offerId}`,
  }),
  birthday_offer: (p, c) => ({
    title: "Happy birthday",
    body: `${shop(c)} sent you a birthday offer.`,
    path: `/offers/${p.offerId}`,
  }),
  winback_offer: (p, c) => ({
    title: "An offer for you",
    body: `${shop(c)} would love to see you again.`,
    path: `/offers/${p.offerId}`,
  }),
  // P3-12: the month only (the numbers stay on the recap); opens Me's recap card. Noon UTC on the 1st is that UK month.
  monthly_recap: (p) => ({
    title: `Your ${formatMonthYear(new Date(`${p.month}-01T12:00:00Z`))} recap`,
    body: "Your visits, gold and favourite shop last month. Tap to see it.",
    path: "/me#recap",
  }),
  // P3-09: the multiplier and the end the shop set ("5pm"), on the shop's own clock; opens the shop page, where members ask for gold.
  happy_hour_started: (p, c) => ({
    title: `Happy hour${at(c)}`,
    body: `${multiplierLabel(p.percent)} gold until ${timeLabel(happyHourEnd(p, c))}. Ask for your gold before it ends.`,
    path: `/shops/${p.shopId}`,
  }),
  offer_reminder: (p, c) => ({
    title: "Offer ending soon",
    body: `Your saved offer${at(c)} ends soon.`,
    path: `/offers/${p.offerId}`,
  }),
  feedback_alert: (p) => ({
    title: "New feedback",
    body: "A customer left private feedback.",
    path: `/dashboard/feedback/${p.feedbackId}`,
  }),
  // Generic on purpose (MUST 12): the reply's text stays in the inbox. C-206: opens the reply in view.
  feedback_reply: (p, c) => ({
    title: "New reply",
    body: `${shop(c)} replied to your feedback.`,
    path: `/shops/${p.shopId}#feedback-${p.feedbackId}`,
  }),
  data_export_ready: (p) => ({
    title: "Your data is ready",
    body: `Download your copy from Me until ${day(p.availableUntil)}.`,
    path: "/me",
  }),
  account_recovery_pending: (p) => ({
    title: "Login email changing",
    body: `Your login email changes on ${day(p.changesAt)}. Not you? Cancel it in Me.`,
    path: "/me",
  }),
  // P4-08 (M10): generic on purpose, like `feedback_reply`: the team's message stays in the inbox.
  fraud_review: () => ({
    title: "Message from Moz Rewards",
    body: "The Moz Rewards team sent you a message about a points review.",
    path: "/notifications",
  }),
  fraud_staff_suspended: () => ({
    title: "Team member suspended",
    body: "Moz Rewards suspended a team member's access after a points review. See your Team page.",
    path: "/dashboard/team",
  }),
  account_recovery_alert: (p) => ({
    title: "Account recovery",
    body:
      p.event === "approved"
        ? "An account recovery was approved."
        : p.event === "completed"
          ? "An account recovery was completed."
          : "An account recovery failed its last check.",
    path: "/admin/customers/requests",
  }),
  // P4-04: the words live in `src/lib/moderation/notices.ts` (the report sheet shows the same acknowledgement).
  report_received: () => ({
    title: "Report received",
    body: REPORT_ACKNOWLEDGEMENT,
    path: PUSH_FALLBACK_PATH,
  }),
  report_decided: (p) => ({
    title: "Report reviewed",
    body: reportDecidedText(p.kind, p.outcome),
    path: PUSH_FALLBACK_PATH,
  }),
  moderation_notice: (p) => ({
    title: sellerNoticeTitle(p),
    body: sellerNoticeText(p),
    path: appealPath(p.actionId),
  }),
  appeal_decided: (p) => ({
    title: "Appeal decided",
    body: appealDecidedText(p.granted, p.restored, p.atLimit === true),
    path: appealPath(p.actionId),
  }),
  // P4-09 (decision 7): the admin's own words (plain, no links: refused at compose and by the database); the body's
  // first line only, cut to 120 characters. The composer says "Shown on lock screens".
  broadcast: (p) => ({
    title: oneLine(p.title),
    body: broadcastPushBody(p.body),
    path: "/dashboard",
  }),
};

/**
 * Control, bidi and other format characters never reach a lock screen (a shop name is the only free text here); the
 * zero-width joiner stays, or emoji sequences would split.
 */
const UNSAFE = /(?!\u200D)[\p{Cc}\p{Cf}]/gu;
const graphemes = new Intl.Segmenter("en-GB", { granularity: "grapheme" });

/** At most `max` graphemes, with "…" when cut. */
export function cutGraphemes(text: string, max: number): string {
  const parts = Array.from(graphemes.segment(text), (s) => s.segment);
  return parts.length <= max ? text : `${parts.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** The path if it is same-origin (`/x`, never `//x` or `/\x`), else the inbox. */
export function safePushPath(path: string, origin: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\"))
    return PUSH_FALLBACK_PATH;
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : PUSH_FALLBACK_PATH;
  } catch {
    return PUSH_FALLBACK_PATH;
  }
}

/** The push service's `Topic` (and nothing else): ≤ 32 base64url characters, a hash of the notification id. */
export const pushTopic = (notificationId: string): string =>
  createHash("sha256").update(notificationId).digest("base64url").slice(0, 32);

const bytes = (s: string): number => Buffer.byteLength(s, "utf8");

/**
 * One notification's title, body and same-origin path from its type's copy (the push message and the inbox row, P3-07),
 * or null when its type is unknown or its payload doesn't match the type. Control and format characters are stripped.
 */
export function notificationContent(
  row: { type: string; payload: unknown },
  ctx: PushContext,
  origin: string,
): PushContent | null {
  if (!Object.hasOwn(NOTIFICATION_TYPES, row.type)) return null;
  const type = row.type as NotificationType;
  const parsed = NOTIFICATION_TYPES[type].payload.safeParse(row.payload);
  if (!parsed.success) return null;
  const clean = {
    shopName: ctx.shopName?.replace(UNSAFE, "").trim() || null,
    country: ctx.country,
  };
  const copy = (PUSH_COPY[type] as Copy<NotificationType>)(parsed.data, clean);
  return {
    title: copy.title.replace(UNSAFE, ""),
    body: copy.body.replace(UNSAFE, ""),
    path: safePushPath(copy.path, origin),
  };
}

/**
 * The message for one notification, or null when its type is unknown or its payload doesn't match the type (nothing
 * is sent then).
 */
export function buildPushPayload(
  row: { id: string; type: string; payload: unknown },
  ctx: PushContext,
  origin: string,
): string | null {
  const copy = notificationContent(row, ctx, origin);
  if (!copy) return null;
  let title = cutGraphemes(copy.title, TITLE_MAX);
  let body = cutGraphemes(copy.body, BODY_MAX);
  const { path } = copy;
  const encode = () => JSON.stringify({ v: 1, id: row.id, title, body, path });
  let out = encode();
  while (bytes(out) > PUSH_PAYLOAD_MAX_BYTES && (body.length > 1 || title.length > 1)) {
    if (body.length > 1) body = cutGraphemes(body, Array.from(graphemes.segment(body)).length - 1);
    else title = cutGraphemes(title, Array.from(graphemes.segment(title)).length - 1);
    out = encode();
  }
  return bytes(out) <= PUSH_PAYLOAD_MAX_BYTES ? out : null;
}
