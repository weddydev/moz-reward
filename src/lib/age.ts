/**
 * P4-03 18+ confirmation (PRODUCT §3, §13; COMPLIANCE §7; plan `docs/phases/P4-03-plan.md` §4, §9 MUST 5–8): the
 * age rule by birth month and year, against this month in London. Someone is 18 or over when they were born in or
 * before this London month 18 years ago (month granularity, the brief's rule: on 10 Dec 2026, Dec 2008 passes and
 * Jan 2009 fails). The database's `customer_confirm_adult` applies the same rule and is the authority; this copy
 * drives the form's choices and its tests. The month and year are checked once and never stored.
 */

import { londonDate } from "./time";

export type YearMonth = { year: number; month: number };

/** What an answer means: 18 or over, under 18, under 13 (the same refusal, a different message), or not a valid date. */
export type AgeAnswer = "adult" | "under_18" | "under_13" | "invalid";

export const ADULT_AGE = 18;
export const MIN_APP_AGE = 13;
/** An answer more than this many years ago is refused as invalid. */
export const AGE_MAX_YEARS = 120;

const monthIndex = (ym: YearMonth): number => ym.year * 12 + ym.month;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** This month in London at `now` (from the London calendar date: the zone is named in src/lib/time.ts only). */
export function londonYearMonth(now: Date): YearMonth {
  const [year = "", month = ""] = londonDate(now).split("-");
  return { year: Number(year), month: Number(month) };
}

/** Whole numbers in range, not after this month and not more than 120 years ago. */
function isValid(born: YearMonth, today: YearMonth): boolean {
  if (!Number.isInteger(born.year) || !Number.isInteger(born.month)) return false;
  if (born.month < 1 || born.month > 12) return false;
  const b = monthIndex(born);
  const t = monthIndex(today);
  return b <= t && b >= t - AGE_MAX_YEARS * 12;
}

export function ageAnswer(born: YearMonth, today: YearMonth): AgeAnswer {
  if (!isValid(born, today)) return "invalid";
  const b = monthIndex(born);
  const t = monthIndex(today);
  if (b <= t - ADULT_AGE * 12) return "adult";
  return b <= t - MIN_APP_AGE * 12 ? "under_18" : "under_13";
}

export const isAdultByMonth = (born: YearMonth, today: YearMonth): boolean =>
  ageAnswer(born, today) === "adult";

/** The year select's choices, newest first: this year back to 120 years ago (it starts empty, §9 MUST 5). */
export function birthYearOptions(today: YearMonth): number[] {
  return Array.from({ length: AGE_MAX_YEARS + 1 }, (_, i) => today.year - i);
}

/** "January" … "December" for month 1–12 (the form's month select and its neutral double-check). */
export const monthName = (month: number): string => MONTH_NAMES[month - 1] ?? "";

/**
 * Why support cleared an under-18 answer (plan §4, §9 SHOULD 3): a code only, so the audit row holds no free text and
 * no birth data. Clearing never sets the flag: the customer answers again.
 */
export const AGE_CLEAR_REASONS = ["entered_wrong_date", "age_verified", "other"] as const;
export type AgeClearReason = (typeof AGE_CLEAR_REASONS)[number];

export const AGE_CLEAR_REASON_LABELS: Record<AgeClearReason, string> = {
  entered_wrong_date: "They chose the wrong date by mistake",
  age_verified: "Support confirmed they are 18 or over",
  other: "Another reason",
};
