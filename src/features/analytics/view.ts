/**
 * The Analytics page's view (P2-07, PRODUCT §14): KPI cards, chart series and the axis ticks, built from the
 * report. Pure, so the labels, the tick spacing and the empty states are unit-tested; the page renders.
 */
import type { AnalyticsDay, AnalyticsRange, AnalyticsReport } from "@/lib/dashboard/analytics";

export type AnalyticsKpiKey = "visits" | "repeat" | "gold" | "redeemed" | "joins" | "claims";

export type AnalyticsKpi = {
  key: AnalyticsKpiKey;
  label: string;
  value: string;
  note: string;
  series: number[];
};

export type ChartPoint = { date: string; value: number; title: string };

export type ChartView = { points: ChartPoint[]; total: string; empty: boolean };

const count = new Intl.NumberFormat("en-GB");
/** "−120", never "-120": the typographic minus, as elsewhere in the app's numbers. */
export const fmt = (n: number): string => count.format(n).replace("-", "−");

const DAY_MONTH = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const LONG = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const YEAR = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const noon = (date: string): Date => new Date(`${date}T12:00:00Z`);

/** "7 Nov" (axis) and "Sat 7 Nov" (a bar's title and the screen-reader table). */
export const dayMonth = (date: string): string => DAY_MONTH.format(noon(date));
export const longDay = (date: string): string => LONG.format(noon(date)).replace(",", "");
/** "7 Nov 2026" (UK copy, CLAUDE.md §5). */
export const fullDate = (date: string): string => YEAR.format(noon(date));

/**
 * Which days get an axis label: about `max` evenly spaced, always the first and the last, so 7 days label every
 * day and 90 days label roughly every 15th. Indexes in ascending order, no repeats.
 */
export function tickIndexes(n: number, max = 6): number[] {
  if (n <= 0) return [];
  if (n <= max + 1) return Array.from({ length: n }, (_, i) => i);
  const step = (n - 1) / (max - 1);
  const out = new Set<number>();
  for (let k = 0; k < max; k += 1) out.add(Math.round(k * step));
  return [...out].sort((a, b) => a - b);
}

const plural = (n: number, one: string, many: string): string =>
  `${fmt(n)} ${n === 1 ? one : many}`;

function series(
  days: readonly AnalyticsDay[],
  pick: (d: AnalyticsDay) => number,
  describe: (n: number) => string,
): ChartView {
  const values = days.map(pick);
  return {
    points: days.map((d, i) => ({
      date: d.date,
      value: values[i] ?? 0,
      title: `${longDay(d.date)}: ${describe(values[i] ?? 0)}`,
    })),
    total: fmt(values.reduce((a, b) => a + b, 0)),
    empty: values.every((v) => v === 0),
  };
}

export type AnalyticsView = {
  heading: string;
  kpis: AnalyticsKpi[];
  visits: ChartView;
  repeat: ChartView;
  gold: ChartView;
  redeemed: ChartView;
  members: ChartView;
  joins: ChartView;
  claims: ChartView;
  /** Nothing at all happened in the period and the shop has no members: one empty state for the page. */
  quiet: boolean;
};

export function analyticsView(report: AnalyticsReport, range: AnalyticsRange): AnalyticsView {
  const { days, summary: s } = report;
  const first = days[0]?.date;
  const last = days.at(-1)?.date;
  const growth =
    s.growthPercent === null
      ? `${plural(s.membersEnd, "member", "members")} now`
      : `${s.growthPercent > 0 ? "+" : ""}${fmt(s.growthPercent)}% members (${fmt(s.membersEnd)} now)`;
  return {
    heading:
      first && last
        ? `Last ${String(range)} days: ${fullDate(first)} to ${fullDate(last)}, UK time.`
        : `Last ${String(range)} days, UK time.`,
    kpis: [
      {
        key: "visits",
        label: "Visits",
        value: fmt(s.visits),
        note: plural(s.visitors, "member visited", "members visited"),
        series: days.map((d) => d.visits),
      },
      {
        key: "repeat",
        label: "Repeat rate",
        value: `${fmt(s.repeatPercent)}%`,
        note:
          s.visitors === 0
            ? "No visitors yet"
            : `${fmt(s.returning)} of ${plural(s.visitors, "visitor", "visitors")} came back`,
        series: days.map((d) => d.repeatPercent),
      },
      {
        key: "gold",
        label: "Gold issued",
        value: fmt(s.gold),
        note: "Earned and bonus gold, less reversals",
        series: days.map((d) => d.gold),
      },
      {
        key: "redeemed",
        label: "Rewards redeemed",
        value: fmt(s.redeemed),
        note: "Confirmed by your team",
        series: days.map((d) => d.redeemed),
      },
      {
        key: "joins",
        label: "New members",
        value: fmt(s.joins),
        note: growth,
        series: days.map((d) => d.members),
      },
      {
        key: "claims",
        label: "Offer claims",
        value: fmt(s.claims),
        note: "Offers claimed by members",
        series: days.map((d) => d.claims),
      },
    ],
    visits: series(
      days,
      (d) => d.visits,
      (n) => plural(n, "visit", "visits"),
    ),
    repeat: series(
      days,
      (d) => d.repeatPercent,
      (n) => `${fmt(n)}% came back`,
    ),
    gold: series(
      days,
      (d) => d.gold,
      (n) => `${fmt(n)} gold`,
    ),
    redeemed: series(
      days,
      (d) => d.redeemed,
      (n) => plural(n, "reward redeemed", "rewards redeemed"),
    ),
    members: series(
      days,
      (d) => d.members,
      (n) => plural(n, "member", "members"),
    ),
    joins: series(
      days,
      (d) => d.joins,
      (n) => plural(n, "new member", "new members"),
    ),
    claims: series(
      days,
      (d) => d.claims,
      (n) => plural(n, "claim", "claims"),
    ),
    quiet:
      s.visits === 0 && s.joins === 0 && s.redeemed === 0 && s.gold === 0 && s.membersEnd === 0,
  };
}

/** Line chart geometry in a `100 × 100` viewBox (y down): one point per day; `max` 0 draws a flat floor. */
export function linePoints(values: readonly number[], max: number): string {
  const n = values.length;
  if (n === 0) return "";
  const top = Number.isFinite(max) && max > 0 ? max : 0;
  const y = (v: number): number =>
    top === 0 ? 100 : 100 - (Math.min(Math.max(Number.isFinite(v) ? v : 0, 0), top) / top) * 100;
  const x = (i: number): number => (n === 1 ? 50 : (i / (n - 1)) * 100);
  return values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(" ");
}

/** A readable top for a chart's scale: the max rounded up to 1, 2, 2.5 or 5 × a power of ten (0 stays 0). */
export function niceMax(values: readonly number[]): number {
  const max = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  if (max === 0) return 0;
  const mag = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * mag >= max) ?? 10;
  return step * mag;
}
