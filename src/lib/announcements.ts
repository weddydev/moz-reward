/**
 * Announcement rules (P3-08; PRODUCT §9, §14 "Announcements", §15; COMPLIANCE §3; DECISIONS 6 Dec "P3-08"). Pure:
 * every rule takes the instant it judges, so the job and the tests inject their clock.
 *
 * - **The shop's notice cap:** at most 2 notices per shop in any rolling 7 days, counting announcements, offer
 *   notifications and happy-hour start notices together. A window is `(t − 7 days, t]`, so a notice exactly 7 days
 *   after another no longer shares its window. A scheduled notice holds its slot from the moment it is scheduled, at
 *   its send time: a new notice at `at` must keep every window it falls in (those ending between `at` and
 *   `at + 7 days`) at 2 or fewer. The service runs this inside one locked transaction per shop.
 * - **Send times:** the owner picks a date and time on the shop's own clock (UK time; a demo country's shop its own,
 *   DI-03) to the minute; stored as UTC. A time that
 *   doesn't exist (the hour the clocks skip in late March) is refused with a message; a time that happens twice
 *   (late October) means the first (BST). A time already past is refused; at most 30 days ahead.
 */
import { formatDate, formatTime } from "./format-date";
import { phonesRingAt, quietHoursEnd } from "./push-schedule";
import { shopInstant, shopWall } from "./time";

export const ANNOUNCEMENT_LIMITS = { title: 60, body: 300 } as const;

/**
 * scheduled → sending → sent; scheduled → cancelled (owner, before the send starts); scheduled → not_sent (the shop's
 * plan no longer allowed it at send time; the owner is told).
 */
export const ANNOUNCEMENT_STATUSES = [
  "scheduled",
  "sending",
  "sent",
  "cancelled",
  "not_sent",
] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

/** What counts toward the shop's cap (one ledger, `shop_notices`). */
export const SHOP_NOTICE_KINDS = ["announcement", "offer", "happy_hour"] as const;
export type ShopNoticeKind = (typeof SHOP_NOTICE_KINDS)[number];

export const SHOP_NOTICE_CAP = 2;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const SHOP_NOTICE_WINDOW_MS = 7 * DAY;
/** How far ahead an announcement may be scheduled (PRODUCT is silent; offers' longest run, DECISIONS 6 Dec). */
export const ANNOUNCEMENT_MAX_AHEAD_DAYS = 30;

export const ANNOUNCEMENT_MESSAGES = {
  noPermission: "Only the shop's owner can send announcements.",
  capReached: (freesAt: Date | null, country?: string): string =>
    freesAt
      ? `You've used both notices for this week. The next one frees on ${formatDayTime(freesAt, undefined, country)}.`
      : "You've used both notices for this week. Cancel a scheduled one to free a slot.",
  past: "That time has already passed. Pick a later time.",
  tooFar: `You can schedule up to ${String(ANNOUNCEMENT_MAX_AHEAD_DAYS)} days ahead.`,
  badTime: "Pick a valid date and time.",
  missingHour: (day: string, time: string): string =>
    `${time} doesn't exist on ${formatDate(new Date(`${day}T12:00:00Z`))}: the clocks go forward an hour. Pick another time.`,
  offerGone: "That offer isn't live any more. Pick a live offer or send without one.",
  notFound: "We couldn't find that announcement.",
  alreadySent: "This announcement has already been sent.",
  alreadyCancelled: "This one was already cancelled.",
  notScheduled: "Only a scheduled announcement can be cancelled.",
} as const;

/**
 * An offer's notification (P3-04 `notify`, sent through the shop's cap; DECISIONS 6 Dec "P3-08 step B"): chosen at
 * publish, it goes when the offer starts (at once, or at a later start). scheduled → sending → sent; scheduled →
 * not_sent (the offer wasn't running at its start, or the plan no longer allowed it). Moving a later start moves it;
 * ending the offer before it goes removes it. No row while `notify` is on means the cap was full at publish.
 */
export const OFFER_NOTICE_STATUSES = ["scheduled", "sending", "sent", "not_sent"] as const;
export type OfferNoticeStatus = (typeof OFFER_NOTICE_STATUSES)[number];

export const OFFER_NOTICE_MESSAGES = {
  /** After publish (or a moved start) when the cap is full: the offer is live, nobody is told. */
  notNotified: (freesAt: Date | null, country?: string): string =>
    freesAt
      ? `Published, not notified: you've used both notices for this week. The next one frees on ${formatDayTime(freesAt, undefined, country)}; you can link this offer in an announcement then.`
      : "Published, not notified: you've used both notices for this week.",
  /** After a moved start when the week of the new start is full: saved, the notice is dropped. */
  movedNotNotified: (freesAt: Date | null, country?: string): string =>
    freesAt
      ? `Saved. Members won't be told: both notices are used in the week of the new start (the next one frees on ${formatDayTime(freesAt, undefined, country)}).`
      : "Saved. Members won't be told: both notices are used in the week of the new start.",
} as const;

export type OfferNoticeView = {
  status: OfferNoticeStatus;
  sendAt: Date;
  sentAt: Date | null;
  /** Null for an 18+ offer's notice: the count would give away the shop's 18+ members (P5-06 M1). */
  recipientCount: number | null;
} | null;

/** Who an offer's notice goes to: consent is the rule everywhere (COMPLIANCE §3), so it is always said. */
const toldMembers = (group: boolean): string =>
  group
    ? "Members in that group who said yes to your offers"
    : "Members who said yes to your offers";

/**
 * The toast after a publish or a moved start (`done`: "Published." / "Saved."): who is told and when, with the time
 * phones ring when it falls in the shop's quiet hours (or that they won't: a Daily Drop is over by then, and its held
 * push is dropped). `notice` null: the owner left "Tell your members" off.
 */
export function offerNoticeToast(
  done: "Published." | "Saved.",
  notice: { sendAt: Date; group: boolean; endsAt: Date | null } | null,
  now: Date,
  country?: string,
): string {
  if (!notice) return done === "Published." ? `${done} Your members weren't told.` : done;
  const { sendAt } = notice;
  const who = toldMembers(notice.group);
  const later = sendAt.getTime() - now.getTime() > MINUTE;
  const rings = phonesRingAt(later ? sendAt : now, country);
  if (later)
    return `${done} ${who} will be told when it starts (${formatDayTime(sendAt, undefined, country)}).${rings ? ` Phones ring at ${rings}.` : ""}`;
  if (rings && notice.endsAt && notice.endsAt <= quietHoursEnd(now, country))
    return `${done} ${who} get it in their inbox now. Phones stay quiet at night, and this ends before ${rings}.`;
  return rings
    ? `${done} ${who} get it in their inbox now, and phones ring at ${rings}.`
    : `${done} ${who} are being told now.`;
}

/**
 * What a private offer does, before and after sending: the same words whoever it was for and whatever happened, since
 * anything more would tell the shop who said yes, muted it or is under 18 (DECISIONS 4 Dec "P3-06 design" (3)).
 */
export function privateOfferReach(now: Date, country?: string): string {
  const rings = phonesRingAt(now, country);
  return `Members who said yes to your offers get it in their inbox now, at most 2 a week each.${rings ? ` Phones ring at ${rings}.` : ""}`;
}

/** Under this, a count of members reached is shown as "fewer than 5": it would tell who said yes. */
export const SMALL_COUNT = 5;

/**
 * The editor's line about a live offer's notification (null: the owner didn't ask for one), on the shop's clock.
 * No count (null) for an 18+ offer or one for a group, and none under `SMALL_COUNT`: in a small shop the number would
 * say which member said yes (security review, 23 Dec).
 */
export function offerNoticeLine(
  notify: boolean,
  notice: OfferNoticeView,
  now: Date,
  country?: string,
): string | null {
  if (!notify) return null;
  if (!notice)
    return "Members weren't told: both of this week's notices were used when it was published.";
  switch (notice.status) {
    case "scheduled":
      return notice.sendAt <= now
        ? "Members who said yes to your offers are being told now."
        : `Members who said yes to your offers will be told when it starts (${formatDayTime(notice.sendAt, undefined, country)}).`;
    case "sending":
      return "Telling members now.";
    case "sent": {
      const n = notice.recipientCount;
      if (n === null)
        return `Members were told on ${formatDayTime(notice.sentAt ?? notice.sendAt, undefined, country)}.`;
      if (n < SMALL_COUNT)
        return `Sent on ${formatDayTime(notice.sentAt ?? notice.sendAt, undefined, country)} to the members who said yes to your offers, fewer than ${String(SMALL_COUNT)} so far. More hear from you once they tap "Get offers" on your shop's page.`;
      return `Told ${n.toLocaleString("en-GB")} members on ${formatDayTime(notice.sentAt ?? notice.sendAt, undefined, country)}.`;
    }
    case "not_sent":
      return "Members weren't told: the offer wasn't running when the notice was due.";
  }
}

/**
 * `9 Dec, 14:05` (UK time, or the shop's own given its `country`): when a slot frees. Given `now`, a time in another
 * year names it (`9 Dec 2025, 14:05`), so history isn't ambiguous across years (P3-C close D7).
 */
export function formatDayTime(at: Date, now?: Date, country?: string): string {
  const [day = "", month = "", year = ""] = formatDate(at, country).split(" ");
  const otherYear = now !== undefined && formatDate(now, country).split(" ")[2] !== year;
  return `${day} ${month}${otherYear ? ` ${year}` : ""}, ${formatTime(at, country)}`;
}

const inWindow = (x: number, end: number): boolean => x > end - SHOP_NOTICE_WINDOW_MS && x <= end;

/** The most notices any window that holds `at` would count, without a notice at `at` itself. */
function busiest(existing: readonly number[], at: number): number {
  const ends = [at, ...existing.filter((e) => e > at && e < at + SHOP_NOTICE_WINDOW_MS)];
  return Math.max(...ends.map((end) => existing.filter((x) => inWindow(x, end)).length));
}

/** Whether one more notice at `at` keeps every rolling 7-day window at the cap or under. */
export function noticeFits(existing: readonly Date[], at: Date): boolean {
  return busiest(ms(existing), at.getTime()) < SHOP_NOTICE_CAP;
}

const ms = (dates: readonly Date[]): number[] => dates.map((d) => d.getTime());

export type NoticeQuota = {
  /** Notices a send right now may still use (0–2). */
  left: number;
  /** The first moment after `now` when more would be left (null: nothing frees by time alone, or 2 are left). */
  freesAt: Date | null;
};

/** What a send right now has left, and when the next slot frees (the compose page's "1 of 2 left; next frees …"). */
export function noticeQuota(existing: readonly Date[], now: Date): NoticeQuota {
  const all = ms(existing);
  const leftAt = (t: number): number => Math.max(0, SHOP_NOTICE_CAP - busiest(all, t));
  const left = leftAt(now.getTime());
  if (left >= SHOP_NOTICE_CAP) return { left, freesAt: null };
  const candidates = [...new Set(all.map((x) => x + SHOP_NOTICE_WINDOW_MS))]
    .filter((c) => c > now.getTime())
    .sort((a, b) => a - b);
  const frees = candidates.find((c) => leftAt(c) > left);
  return { left, freesAt: frees === undefined ? null : new Date(frees) };
}

/** `1 of 2 left; next frees 9 Dec, 14:05` (the second half only while a slot is used and one frees by time). */
export function quotaLabel(q: NoticeQuota, country?: string): string {
  const head = `${String(q.left)} of ${String(SHOP_NOTICE_CAP)} left`;
  return q.left < SHOP_NOTICE_CAP && q.freesAt
    ? `${head}; next frees ${formatDayTime(q.freesAt, undefined, country)}`
    : head;
}

/** A slot that counts toward the cap, with who used it (a team member's name as stored, or "A former team member";
 * null: the worker, or a slot from before names were kept). */
export type UsedSlot = { countsAt: Date; kind: ShopNoticeKind; who: string | null };

const SLOT_KIND: Record<ShopNoticeKind, string> = {
  announcement: "announcement",
  offer: "offer",
  happy_hour: "happy hour",
};

/**
 * `Used: Sam Patel (offer), 7 Dec, 14:05 · Happy hour (automatic), 9 Dec, 17:00` (P3-14, human 8 Dec: staff with offer
 * rights spend the shop's notices, so the owner's quota line says who). Only slots in the rolling week either side of
 * `now`, oldest first; null when there are none.
 */
export function quotaUsedByLabel(
  slots: readonly UsedSlot[],
  now: Date,
  country?: string,
): string | null {
  const t = now.getTime();
  const shown = slots
    .filter(
      (s) =>
        s.countsAt.getTime() > t - SHOP_NOTICE_WINDOW_MS &&
        s.countsAt.getTime() <= t + SHOP_NOTICE_WINDOW_MS,
    )
    .toSorted((a, b) => a.countsAt.getTime() - b.countsAt.getTime());
  if (shown.length === 0) return null;
  const item = (s: UsedSlot): string => {
    const what =
      s.who !== null
        ? `${s.who} (${SLOT_KIND[s.kind]})`
        : s.kind === "happy_hour"
          ? "Happy hour (automatic)"
          : `${SLOT_KIND[s.kind].charAt(0).toUpperCase()}${SLOT_KIND[s.kind].slice(1)}`;
    return `${what}, ${formatDayTime(s.countsAt, now, country)}`;
  };
  return `Used: ${shown.map(item).join(" · ")}`;
}

export type SendTime = { ok: true; at: Date } | { ok: false; message: string };

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The UTC instant of a date (`YYYY-MM-DD`) and time (`HH:MM`) on the shop's clock (`country`; UK time without one).
 * In the UK it is refused when that time doesn't exist that day (the spring gap), and is the first of the two when it
 * happens twice (the autumn repeat); the demo countries never change their clocks. Checks nothing about `now`.
 */
export function parseSendTime(day: string, time: string, country?: string): SendTime {
  const d = DAY_RE.exec(day);
  const t = TIME_RE.exec(time);
  if (!d || !t) return { ok: false, message: ANNOUNCEMENT_MESSAGES.badTime };
  const [y, mo, da] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const wall = Date.UTC(y, mo - 1, da, Number(t[1]), Number(t[2]));
  const check = new Date(wall);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== da)
    return { ok: false, message: ANNOUNCEMENT_MESSAGES.badTime };
  const at = shopInstant(wall, country);
  if (shopWall(at, country) !== wall)
    return { ok: false, message: ANNOUNCEMENT_MESSAGES.missingHour(day, time) };
  return { ok: true, at: new Date(at) };
}

/** `parseSendTime` on UK time (the admin's broadcasts). */
export const parseUkSendTime = (day: string, time: string): SendTime => parseSendTime(day, time);

/**
 * A scheduled send time against the clock: after `now` (a time in the current minute that has passed is past) and at
 * most 30 days ahead.
 */
export function checkSendTime(at: Date, now: Date): SendTime {
  if (at.getTime() <= now.getTime()) return { ok: false, message: ANNOUNCEMENT_MESSAGES.past };
  if (at.getTime() > now.getTime() + ANNOUNCEMENT_MAX_AHEAD_DAYS * DAY)
    return { ok: false, message: ANNOUNCEMENT_MESSAGES.tooFar };
  return { ok: true, at };
}
