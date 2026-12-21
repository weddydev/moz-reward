/**
 * Offers and the Daily Drop (P3-04, PRODUCT §8; plan `docs/phases/P3-04-plan.md` §1–2; DECISIONS 4 Dec "P3-04
 * design"). Client-safe pure rules: the service runs them with its injected clock, the form shows the same words.
 * The database holds the clock-free invariants (migration 0065: CHECKs, `offers_guard`, the one-Drop-per-UK-day
 * index), so these are the friendly first answer and the time-of-day rules.
 */
import { addDays, addLondonDays, londonDate, londonInstant } from "../time";

export const OFFER_KINDS = ["shop", "daily_drop"] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

export const OFFER_STATUSES = ["draft", "live", "ended", "removed"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OFFER_AUDIENCES = ["all", "members", "segment"] as const;
export type OfferAudience = (typeof OFFER_AUDIENCES)[number];

/** As stored: a private offer (P3-06) is sent to chosen members, never picked in the offer form. */
export const STORED_OFFER_AUDIENCES = [...OFFER_AUDIENCES, "private"] as const;
export type StoredOfferAudience = (typeof STORED_OFFER_AUDIENCES)[number];

/**
 * P2-03's segment builders (`CUSTOMER_SEGMENTS` minus `all`). There is no rating segment and never will be
 * (COMPLIANCE §1: no offer is ever targeted by a review or a star rating); a unit test keeps the two lists equal.
 */
export const OFFER_SEGMENTS = ["lapsed", "close", "top", "new"] as const;
export type OfferSegment = (typeof OFFER_SEGMENTS)[number];
export const isOfferSegment = (v: string): v is OfferSegment =>
  (OFFER_SEGMENTS as readonly string[]).includes(v);

/** Field limits (the `offers_*` CHECKs say the same; lengths are code points, like Postgres `char_length`). */
export const OFFER_LIMITS = {
  title: 60,
  description: 300,
  terms: 500,
  claimsMax: 10,
  stockMax: 10_000,
  minDays: 1,
  maxDays: 30,
} as const;

/** Characters as the database counts them (an emoji or an accented letter is one). */
export const codePoints = (s: string): number => Array.from(s).length;

export const OFFER_MESSAGES = {
  startPast: "The start can't be in the past. Choose a later time, or start now.",
  tooShort: "An offer runs for at least a day.",
  tooLong: "An offer can run for up to 30 days.",
  endPast: "The end can't be in the past. To stop the offer now, use End early.",
  startLocked: "The offer has started, so its start can't change.",
  audienceLocked: "Who sees the offer can't change once it's published.",
  ageLocked: "Once published, an offer can be marked 18+ but not unmarked.",
  claimsLower: "Claims per customer can go up but not down once published.",
  stockBelowClaims: (claimed: number) =>
    `Stock can't be lower than the ${String(claimed)} already claimed.`,
  dropTaken: "You've already posted today's Daily Drop. The next one can go up after midnight.",
  /** DI-03: the same at a non-UK shop: `time` is UK midnight on its clock. */
  dropTakenUntil: (time: string) =>
    `You've already posted today's Daily Drop. The next one can go up after ${time}.`,
  dropFixed: "A Daily Drop runs until 23:59 today; its times can't be changed.",
  bannerNeeded: "Add a banner before you publish.",
  bannerNotReady: "The banner isn't ready yet. Try again in a moment.",
  bannerExpired: "This banner has expired. Please make or upload it again.",
  bannerFailed: "We couldn't make the banner. Please try again.",
  bannerSlow: "Your banner is taking longer than usual. Please try again in a minute.",
  datesNeeded: "Choose when the offer ends.",
  notEditable: "This offer has ended, so it can't be changed.",
  notDraft: "Only a draft can be deleted. Use End early to stop a live offer.",
  alreadyLive: "This offer is already published.",
  notLive: "Only a live offer can be ended early.",
  noPermission: "Ask the shop's owner to let you manage offers.",
} as const;

export type WindowResult =
  | { ok: true; startsAt: Date; endsAt: Date }
  | { ok: false; field: "startsAt" | "endsAt"; message: string };

/**
 * A shop offer's run: it starts `now` (the server clock) or at an instant not before now, and ends 1–30 London
 * calendar days later at most to the minute (`addLondonDays`: the same wall-clock time, so 30 days across a clock
 * change is 30 × 24 h ± 1 h). `ends_at` is exclusive.
 */
export function checkShopOfferWindow(input: {
  start: Date | "now";
  end: Date;
  now: Date;
}): WindowResult {
  const startsAt = input.start === "now" ? input.now : input.start;
  if (startsAt.getTime() < input.now.getTime()) {
    return { ok: false, field: "startsAt", message: OFFER_MESSAGES.startPast };
  }
  const message = endProblem(startsAt, input.end);
  if (message) return { ok: false, field: "endsAt", message };
  return { ok: true, startsAt, endsAt: input.end };
}

/** The 1–30 London day length rule alone (a draft's dates; publish adds the clock rules). */
export function checkOfferLength(startsAt: Date, end: Date): string | null {
  return endProblem(startsAt, end);
}

function endProblem(startsAt: Date, end: Date): string | null {
  if (end.getTime() < addLondonDays(startsAt, OFFER_LIMITS.minDays).getTime()) {
    return OFFER_MESSAGES.tooShort;
  }
  if (end.getTime() > addLondonDays(startsAt, OFFER_LIMITS.maxDays).getTime()) {
    return OFFER_MESSAGES.tooLong;
  }
  return null;
}

/** A live offer's new end: inside its 1–30 day window and after now (stopping it now is End early). */
export function checkLiveEnd(input: { startsAt: Date; end: Date; now: Date }): string | null {
  if (input.end.getTime() <= input.now.getTime()) return OFFER_MESSAGES.endPast;
  return endProblem(input.startsAt, input.end);
}

/** The UK date a Drop belongs to: the London date of its publish instant (the generated `local_date`). */
export const dropDay = (startsAt: Date): string => londonDate(startsAt);

/** A Drop runs until the next London midnight (shown "until 23:59"); `offer_local_date_end` in SQL. */
export const dropEndsAt = (startsAt: Date): Date =>
  new Date(londonInstant(Date.parse(`${addDays(londonDate(startsAt), 1)}T00:00:00Z`)));

export type OfferPhase = "draft" | "scheduled" | "running" | "ended" | "removed";

/** What the shop and customers see now. Natural expiry is derived here; only End early stores `ended`. */
export function offerPhase(
  o: { status: OfferStatus; startsAt: Date | null; endsAt: Date | null },
  now: Date,
): OfferPhase {
  if (o.status !== "live") return o.status;
  const t = now.getTime();
  if (o.endsAt && t >= o.endsAt.getTime()) return "ended";
  if (o.startsAt && t < o.startsAt.getTime()) return "scheduled";
  return "running";
}

/**
 * The Drop "Re-post" copies: yesterday's (UK) published Drop, live or ended, when today has none yet; else null
 * (the button is hidden). A removed Drop is never re-posted. Publishing the copy runs every rule again.
 */
export function repostSource<T extends { localDate: string | null; status: OfferStatus }>(
  drops: readonly T[],
  now: Date,
): T | null {
  const today = londonDate(now);
  const published = drops.filter((d) => d.status !== "draft");
  if (published.some((d) => d.localDate === today)) return null;
  const yesterday = addDays(today, -1);
  return published.find((d) => d.localDate === yesterday && d.status !== "removed") ?? null;
}
