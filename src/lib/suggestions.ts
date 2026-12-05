/**
 * Suggestions inbox rules (P3-10; PRODUCT §10, §14; COMPLIANCE §1, §3; DECISIONS 5 Dec "P3-10"). Pure: every date
 * rule reads Europe/London calendar days from an injected `now`, so a run on a clock-change day (23 or 25 hours)
 * picks the same members as any other day.
 *
 * - Birthday: a run on London day D drafts a treat for each birthday from D+1 to D+7 (7 days ahead; the days in
 *   between catch a missed run or a birthday added late). The cycle is that birthday's date; 29 Feb is kept on 28 Feb
 *   in a year without one. The draft expires at the end of the birthday (00:00 UK the day after).
 * - Win-back: a member whose last visit (or join, if none) is at least the shop's threshold (30/60/90 London days,
 *   default 60) ago. The cycle is the London date of that visit, so a re-run finds the same draft and a visit starts
 *   a new cycle. At most one win-back per member per shop per 60 days, counted from the last one sent or skipped.
 * - Nothing sends by itself: the owner sends, edits and sends, or skips each draft (`src/server/services/suggestions`).
 */
import { OFFER_LIMITS } from "./offers/rules";
import { addDays, daysBetween, londonDate, londonInstant } from "./time";

export const SUGGESTION_KINDS = ["birthday", "winback"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

/** open → one of the rest, once. `not_sent`: the member stopped accepting offers before Send (send-time check). */
export const SUGGESTION_STATUSES = [
  "open",
  "sent",
  "skipped",
  "not_sent",
  "withdrawn",
  "expired",
] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const WINBACK_THRESHOLDS = [30, 60, 90] as const;
export type WinbackThreshold = (typeof WINBACK_THRESHOLDS)[number];
export const DEFAULT_WINBACK_DAYS: WinbackThreshold = 60;
/** PRODUCT §10: max one win-back per customer per shop per 60 days (sent or skipped). */
export const WINBACK_REPEAT_DAYS = 60;
/** PRODUCT §10: the birthday draft appears 7 days before. */
export const BIRTHDAY_LEAD_DAYS = 7;

export const isWinbackThreshold = (n: number): n is WinbackThreshold =>
  (WINBACK_THRESHOLDS as readonly number[]).includes(n);

/** What a draft private offer holds (an owner's saved template has the same shape). */
export type SuggestionDraft = {
  title: string;
  description: string;
  terms: string | null;
  /** The offer runs this many days from Send (1–30, the private offer window). */
  validDays: number;
};

export const SUGGESTION_LIMITS = {
  title: OFFER_LIMITS.title,
  description: OFFER_LIMITS.description,
  terms: OFFER_LIMITS.terms,
  minDays: OFFER_LIMITS.minDays,
  maxDays: OFFER_LIMITS.maxDays,
} as const;

/** The drafts a shop gets until its owner saves a template (UK English; the owner edits before sending). */
export const DEFAULT_TEMPLATES: Readonly<Record<SuggestionKind, SuggestionDraft>> = {
  birthday: {
    title: "A birthday treat on us",
    description: "Happy birthday! Enjoy a little treat on us when you next visit.",
    terms: null,
    validDays: 14,
  },
  winback: {
    title: "We've missed you",
    description: "It's been a while. Here's a little something to welcome you back.",
    terms: null,
    validDays: 14,
  },
};

/** The draft a new suggestion copies: the owner's saved template, else the default. Later edits don't touch it. */
export const draftFor = (kind: SuggestionKind, saved: SuggestionDraft | null): SuggestionDraft =>
  saved ?? DEFAULT_TEMPLATES[kind];

const isLeap = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The date (YYYY-MM-DD) of a day+month birthday in `year`; 29 Feb falls on 28 Feb when the year has none. */
export function birthdayInYear(day: number, month: number, year: number): string {
  const d = month === 2 && day === 29 && !isLeap(year) ? 28 : day;
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** One birthday date a run looks for: the cycle, and the stored day+month that fall on it. */
export type BirthdayMatch = { cycle: string; day: number; month: number };

/**
 * The birthdays a run at `now` drafts: every London date from tomorrow to 7 days ahead, with the stored day+month
 * that land on it (28 Feb in a non-leap year also takes 29 Feb).
 */
export function birthdayMatches(now: Date): BirthdayMatch[] {
  const today = londonDate(now);
  const out: BirthdayMatch[] = [];
  for (let ahead = 1; ahead <= BIRTHDAY_LEAD_DAYS; ahead++) {
    const cycle = addDays(today, ahead);
    const [y, m, d] = cycle.split("-").map(Number) as [number, number, number];
    out.push({ cycle, day: d, month: m });
    if (m === 2 && d === 28 && !isLeap(y)) out.push({ cycle, day: 29, month: 2 });
  }
  return out;
}

/** The instant a London calendar date begins (00:00 UK time). */
export const londonDateStart = (isoDate: string): Date =>
  new Date(londonInstant(Date.parse(`${isoDate}T00:00:00Z`)));

/** A birthday draft expires when the birthday is over: 00:00 UK the day after. */
export const birthdayExpiresAt = (cycle: string): Date => londonDateStart(addDays(cycle, 1));

/** The win-back cycle: the London date of the last visit (or the join, before any visit). */
export const winbackCycle = (lastVisitAt: Date | null, joinedAt: Date): string =>
  londonDate(lastVisitAt ?? joinedAt);

/**
 * Win-back is due when the last visit's London date is at least `threshold` days before today. As an instant for
 * the job's query: due ⇔ the visit happened before this (00:00 UK on the day after today − threshold).
 */
export const winbackDueBefore = (now: Date, threshold: WinbackThreshold): Date =>
  londonDateStart(addDays(londonDate(now), 1 - threshold));

export const winbackDue = (anchor: Date, now: Date, threshold: WinbackThreshold): boolean =>
  daysBetween(londonDate(anchor), londonDate(now)) >= threshold;

/**
 * A win-back decided (sent or skipped) at or after this instant blocks a new one: the 60 London days before today
 * (a draft decided 60 days ago no longer counts).
 */
export const winbackRepeatFrom = (now: Date): Date =>
  londonDateStart(addDays(londonDate(now), 1 - WINBACK_REPEAT_DAYS));

export const winbackBlocked = (lastDecidedAt: Date | null, now: Date): boolean =>
  lastDecidedAt !== null &&
  daysBetween(londonDate(lastDecidedAt), londonDate(now)) < WINBACK_REPEAT_DAYS;

/** A member as the job and the send-time check see them. */
export type SuggestionMember = {
  leftAt: Date | null;
  marketingOptIn: boolean | null;
  muted: boolean;
  erased: boolean;
  lastVisitAt: Date | null;
  joinedAt: Date;
};

/** Accepts marketing from this shop now (COMPLIANCE §3): current, opted in, not muted, not erased. */
export const acceptsOffers = (m: SuggestionMember): boolean =>
  m.leftAt === null && m.marketingOptIn === true && !m.muted && !m.erased;

/** What Send does with an open suggestion at `now`: send it, or close it without sending (and why). */
export type SendCheck = "send" | "expired" | "withdrawn" | "not_sent";

export function sendCheck(
  s: { kind: SuggestionKind; cycle: string; expiresAt: Date | null },
  m: SuggestionMember,
  now: Date,
): SendCheck {
  if (s.expiresAt !== null && now.getTime() >= s.expiresAt.getTime()) return "expired";
  if (m.leftAt !== null || m.erased) return "withdrawn";
  // Visited since the draft was made: the win-back has done its job.
  if (s.kind === "winback" && winbackCycle(m.lastVisitAt, m.joinedAt) > s.cycle) return "withdrawn";
  return acceptsOffers(m) ? "send" : "not_sent";
}

export const SUGGESTION_MESSAGES = {
  ownerOnly: "Only the shop's owner can send or skip suggestions.",
  missing: "We couldn't find that suggestion.",
  decided: "This suggestion has already been dealt with.",
  sent: "Sent.",
  skipped: "Skipped.",
  notSent: "Not sent: this member no longer accepts offers from you.",
  expired: "Not sent: the birthday has passed.",
  withdrawn: "Not sent: this member has visited since, or left.",
  saved: "Saved.",
} as const;
