import { formatIsoDay } from "./format-date";
import { addDays, addLondonDays, londonDate, londonInstant, londonWeekStart } from "./time";
import type { DayBucket } from "./dashboard/kpis";
import type { ShopStatus } from "./loyalty/redeem";

/**
 * The weekly owner email (P3-12; PRODUCT §10, ARCHITECTURE §10): Mondays from 09:00 UK, one mail per owner of each
 * shop that is not pending, suspended or closed and has the Settings toggle on (C-131), with last week's KPIs.
 * Pure: the job passes its clock (plan `docs/plans/P3-12.md`).
 *
 * Budget (src/server/emails/budget.ts): paced at ≤ 150 a UK day and, from 70 % of the combined cap, not sent that
 * day; either way the mail waits until 09:00 UK the next day (`weeklyEmailDeferUntil`). A mail still unsent when
 * the next Monday's batch is due (`expiresAt`) is dropped: "dropped for that week", never a week late.
 */
export const WEEKLY_EMAIL_HOUR = 9;

const atLondonHour = (isoDate: string, hour: number): Date =>
  new Date(londonInstant(Date.parse(`${isoDate}T${String(hour).padStart(2, "0")}:00:00Z`)));
const londonMidnight = (isoDate: string): Date => atLondonHour(isoDate, 0);

export type WeeklyEmailWeek = {
  /** The Monday (YYYY-MM-DD, UK) the reported week starts on: also the mail's idempotency part. */
  weekOf: string;
  /** [from, to): Monday 00:00 UK → next Monday 00:00 UK (167 or 169 hours across a clock change). */
  from: Date;
  to: Date;
  /** This Monday 09:00 UK: when the batch for `weekOf` is due. */
  dueAt: Date;
  /** The next Monday 09:00 UK: the next batch is due, so an unsent mail for `weekOf` is dropped. */
  expiresAt: Date;
};

/** The week starting on the Monday `weekOf` (a send re-derives its week from its record, never from its clock). */
export function weeklyEmailWeekOf(weekOf: string): WeeklyEmailWeek {
  const nextMonday = addDays(weekOf, 7);
  const dueAt = atLondonHour(nextMonday, WEEKLY_EMAIL_HOUR);
  return {
    weekOf,
    from: londonMidnight(weekOf),
    to: londonMidnight(nextMonday),
    dueAt,
    expiresAt: addLondonDays(dueAt, 7),
  };
}

/** The last full UK week (Mon–Sun) before `now`, as the job running at `now` reports it. */
export const weeklyEmailWeek = (now: Date): WeeklyEmailWeek =>
  weeklyEmailWeekOf(addDays(londonWeekStart(now), -7));

/** The week's seven UK days, each `[start, end)` (23 or 25 hours across a clock change), for the KPI report. */
export const weeklyEmailDays = (week: WeeklyEmailWeek): DayBucket[] =>
  Array.from({ length: 7 }, (_, i) => {
    const date = addDays(week.weekOf, i);
    return { date, start: londonMidnight(date), end: londonMidnight(addDays(date, 1)) };
  });

/** The shop states whose owners get the weekly email (not pending, suspended or closed). */
export const WEEKLY_EMAIL_STATES: ReadonlySet<ShopStatus> = new Set([
  "active",
  "expiring",
  "grace",
  "restricted",
]);

/** A shop whose owners get the weekly email: not pending, suspended or closed, and not opted out (C-131). */
export const weeklyEmailShopEligible = (shop: {
  status: ShopStatus;
  weeklyEmail: boolean;
}): boolean => shop.weeklyEmail && WEEKLY_EMAIL_STATES.has(shop.status);

/** When a weekly mail that can't go today is tried again: 09:00 UK on the next UK day. */
export const weeklyEmailDeferUntil = (now: Date): Date =>
  atLondonHour(addDays(londonDate(now), 1), WEEKLY_EMAIL_HOUR);

/** True once the next Monday's batch is due: the mail for this week is dropped, not sent late. */
export const weeklyEmailStale = (expiresAt: Date, now: Date): boolean =>
  now.getTime() >= expiresAt.getTime();

/**
 * True while the batch for the last full week is due: from Monday 09:00 UK until the next Monday 09:00 (a restart
 * later in the week fans out what is missing; each mail is recorded once). Before 09:00 on a Monday nothing is due.
 */
export function weeklyEmailDue(now: Date): boolean {
  const w = weeklyEmailWeek(now);
  return now.getTime() >= w.dueAt.getTime() && !weeklyEmailStale(w.expiresAt, now);
}

/** "30 Nov – 6 Dec 2026" (the year on both sides only when the week spans a new year). */
export function weeklyEmailRangeLabel(weekOf: string): string {
  const first = formatIsoDay(weekOf);
  const last = formatIsoDay(addDays(weekOf, 6));
  const year = last.slice(-4);
  return first.endsWith(year) ? `${first.slice(0, -5)} – ${last}` : `${first} – ${last}`;
}
