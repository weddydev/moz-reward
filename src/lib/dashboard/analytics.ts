/**
 * Shop Analytics maths (P2-07, PRODUCT §14 Analytics). Pure: the repo hands in per-UK-day counts and this turns
 * them into the page's series, summary and CSV. Days are UK days from `londonDays` (a day across a clock change
 * is 23 or 25 hours), and every day of the range is present: a day with nothing, or before the shop opened, is 0.
 *
 * Definitions (DECISIONS 1 Dec "P2-07 analytics"):
 *  - visits = approved visits (one `earn` ledger row each), as on the Overview;
 *  - gold issued = earn + bonus gold less reversals, on the day each row was written (as on the Overview);
 *  - rewards redeemed = confirmed redemptions (one `redeem` ledger row each; rewards don't cost gold, §6);
 *  - repeat rate = of the members who visited, the share who have visited more than once (an earlier visit,
 *    or two in the period), whole percent; 0 when nobody visited;
 *  - member growth = members at the end of each day (joined, not left) and the members who joined that day;
 *  - offer claims = offers claimed that day (P3-06).
 */
import { csvRow } from "@/lib/csv";
import { changePercent, type DayBucket, londonDays } from "./kpis";

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export const DEFAULT_RANGE: AnalyticsRange = 30;

/** `?range=` → one of 7/30/90; anything else (missing, "abc", "365", an array) is the default. */
export function parseRange(value: unknown): AnalyticsRange {
  const raw: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
  const n = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  return (ANALYTICS_RANGES as readonly number[]).includes(n)
    ? (n as AnalyticsRange)
    : DEFAULT_RANGE;
}

/** The range's UK days ending today, oldest first, and the `[from, to)` instants that cover them. */
export function analyticsWindow(
  now: Date,
  range: AnalyticsRange,
): { days: DayBucket[]; from: Date; to: Date } {
  const days = londonDays(now, range);
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) throw new Error("analyticsWindow: empty range");
  return { days, from: first.start, to: last.end };
}

const count = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;

/** Whole-percent share of `visitors` who came back; 0 (never NaN or Infinity) when nobody visited. */
export function repeatRate(returning: number, visitors: number): number {
  const v = count(visitors);
  if (v === 0) return 0;
  return Math.round((Math.min(count(returning), v) / v) * 100);
}

/** Members at the end of each day: the start count plus that day's joins less its leaves, carried forward. */
export function runningTotals(
  start: number,
  joins: readonly number[],
  leaves: readonly number[],
): number[] {
  let total = count(start);
  return joins.map((j, i) => {
    total = Math.max(0, total + count(j) - count(leaves[i]));
    return total;
  });
}

/** One UK day's counts as the repo reads them; a day with no row is all zeros. */
export type DailyCounts = {
  visits: number;
  gold: number;
  redeemed: number;
  visitors: number;
  returning: number;
  joins: number;
  leaves: number;
  claims: number;
};

export const EMPTY_DAY: DailyCounts = {
  visits: 0,
  gold: 0,
  redeemed: 0,
  visitors: 0,
  returning: 0,
  joins: 0,
  leaves: 0,
  claims: 0,
};

export type AnalyticsDay = DailyCounts & {
  date: string;
  repeatPercent: number;
  members: number;
};

export type AnalyticsSummary = {
  visits: number;
  visitors: number;
  returning: number;
  repeatPercent: number;
  gold: number;
  redeemed: number;
  claims: number;
  joins: number;
  membersStart: number;
  membersEnd: number;
  /** Whole-percent growth of the member count over the range; null when it started at 0. */
  growthPercent: number | null;
};

export type AnalyticsReport = { days: AnalyticsDay[]; summary: AnalyticsSummary };

/**
 * The range's per-day rows and its totals. `range` holds the period's distinct visitors and how many of them
 * came back: a member who visited on three days is one visitor, so the summary's repeat rate is not the average
 * of the daily ones. Gold is a signed sum (a reversal can make a day negative); everything else is a count.
 */
export function analyticsReport(input: {
  days: readonly DayBucket[];
  daily: ReadonlyMap<string, DailyCounts>;
  membersAtStart: number;
  range: { visitors: number; returning: number };
}): AnalyticsReport {
  const base = input.days.map((d) => ({ date: d.date, ...(input.daily.get(d.date) ?? EMPTY_DAY) }));
  const members = runningTotals(
    input.membersAtStart,
    base.map((d) => d.joins),
    base.map((d) => d.leaves),
  );
  const days: AnalyticsDay[] = base.map((d, i) => ({
    date: d.date,
    visits: count(d.visits),
    gold: Number.isFinite(d.gold) ? Math.trunc(d.gold) : 0,
    redeemed: count(d.redeemed),
    visitors: count(d.visitors),
    returning: Math.min(count(d.returning), count(d.visitors)),
    joins: count(d.joins),
    leaves: count(d.leaves),
    repeatPercent: repeatRate(d.returning, d.visitors),
    claims: count(d.claims),
    members: members[i] ?? 0,
  }));
  const sum = (k: "visits" | "gold" | "redeemed" | "claims" | "joins"): number =>
    days.reduce((a, d) => a + d[k], 0);
  const membersStart = count(input.membersAtStart);
  const membersEnd = days.at(-1)?.members ?? membersStart;
  const visitors = count(input.range.visitors);
  const returning = Math.min(count(input.range.returning), visitors);
  return {
    days,
    summary: {
      visits: sum("visits"),
      visitors,
      returning,
      repeatPercent: repeatRate(returning, visitors),
      gold: sum("gold"),
      redeemed: sum("redeemed"),
      claims: sum("claims"),
      joins: sum("joins"),
      membersStart,
      membersEnd,
      growthPercent: changePercent(membersEnd, membersStart),
    },
  };
}

/**
 * The CSV's columns: aggregates only, one row per UK day. No name, email, phone, member ID or any other
 * per-person column (P2-07 acceptance; a unit test pins this list).
 */
export const ANALYTICS_CSV_COLUMNS = [
  "Date",
  "Visits",
  "Visitors",
  "Returning visitors",
  "Repeat rate %",
  "Gold issued",
  "Rewards redeemed",
  "Offer claims",
  "New members",
  "Members who left",
  "Total members",
] as const;

/**
 * The report as CSV text (BOM-less; the route adds it), header first, CRLF rows. Data cells are an ISO date and
 * integers this module computed, never text anyone typed, so they are written as plain numbers: `csvCell`'s
 * formula guard would turn a negative gold day ("-120") into the text "'-120".
 */
export function analyticsCsv(days: readonly AnalyticsDay[]): string {
  const rows = days.map((d) => {
    const cells = [
      d.visits,
      d.visitors,
      d.returning,
      d.repeatPercent,
      d.gold,
      d.redeemed,
      d.claims,
      d.joins,
      d.leaves,
      d.members,
    ].map((n) => String(Number.isSafeInteger(n) ? n : 0));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : "";
    return `${[date, ...cells].join(",")}\r\n`;
  });
  return csvRow(ANALYTICS_CSV_COLUMNS) + rows.join("");
}
