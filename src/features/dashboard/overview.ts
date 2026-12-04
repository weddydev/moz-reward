/**
 * The shop dashboard Overview's view (P2-01, PRODUCT §14, DESIGN §15 screen 15): KPI cards, the weekly visits
 * chart and the plan banner, built from the repo's per-day totals. Pure, so the role split and the copy are
 * unit-tested; the page decides what it reads and renders.
 */
import {
  changePercent,
  type DayBucket,
  type DayTotals,
  seriesFor,
  sumSince,
  weekStartDate,
} from "@/lib/dashboard/kpis";
import { formatIsoDay } from "@/lib/format-date";
import { PLAN_WINDOWS } from "@/lib/plan-state";
import { addDays, daysBetween } from "@/lib/time";

export type KpiKey = "visits" | "gold" | "joins" | "claims";
export type KpiChange = { text: string; direction: "up" | "down" | "flat" };
export type KpiView = {
  key: KpiKey;
  label: string;
  value: string;
  series: number[];
  change?: KpiChange | undefined;
};
export type ChartBar = {
  date: string;
  label: string;
  title: string;
  value: number;
  today: boolean;
};
export type OverviewView = { kpis: KpiView[]; chart: ChartBar[]; weekVisits: number };

const count = new Intl.NumberFormat("en-GB");
/** "−120", never "-120": the typographic minus, as elsewhere in the app's numbers. */
const fmt = (n: number): string => count.format(n).replace("-", "−");

const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function vsYesterday(series: readonly number[]): KpiChange | undefined {
  const today = series.at(-1) ?? 0;
  const pct = changePercent(today, series.at(-2) ?? 0);
  if (pct === null) return undefined;
  if (pct === 0) return { text: "Same as yesterday", direction: "flat" };
  return pct > 0
    ? { text: `+${fmt(pct)}% vs yesterday`, direction: "up" }
    : { text: `${fmt(pct)}% vs yesterday`, direction: "down" };
}

export function overviewView(input: {
  days: readonly DayBucket[];
  totals: ReadonlyMap<string, DayTotals>;
  now: Date;
}): OverviewView {
  const { days, totals } = input;
  const pick = (k: keyof DayTotals): number[] =>
    seriesFor(days, new Map([...totals].map(([d, t]) => [d, t[k]])));
  const visits = pick("visits");
  const gold = pick("gold");
  const joins = pick("joins");
  const claims = pick("claims");
  const today = (s: readonly number[]): string => fmt(s.at(-1) ?? 0);
  const monday = weekStartDate(input.now);

  return {
    kpis: [
      {
        key: "visits",
        label: "Visits today",
        value: today(visits),
        series: visits,
        change: vsYesterday(visits),
      },
      {
        key: "gold",
        label: "Gold issued today",
        value: today(gold),
        series: gold,
        change: vsYesterday(gold),
      },
      {
        key: "joins",
        label: "New customers this week",
        value: fmt(sumSince(days, joins, monday)),
        series: joins,
      },
      {
        key: "claims",
        label: "Offers claimed today",
        value: today(claims),
        series: claims,
        change: vsYesterday(claims),
      },
    ],
    chart: days.map((d, i) => {
      const at = new Date(`${d.date}T12:00:00Z`);
      const value = visits[i] ?? 0;
      return {
        date: d.date,
        label: WEEKDAY.format(at),
        title: `${DAY_MONTH.format(at).replace(",", "")}: ${fmt(value)} ${value === 1 ? "visit" : "visits"}`,
        value,
        today: i === days.length - 1,
      };
    }),
    weekVisits: visits.reduce((a, b) => a + b, 0),
  };
}

export type PlanBanner = { tone: "warning" | "danger"; title: string; text: string };

/** The owner's plan banner per plan state (PRODUCT §15); P2-10 adds the dates and the reminders. */
export const PLAN_BANNERS = {
  expiring: {
    tone: "warning",
    title: "Your plan ends soon",
    text: "Renew before it ends to keep offers, announcements and your listing running.",
  },
  grace: {
    tone: "warning",
    title: "Your plan has ended",
    text: "You're in the grace period. Renew now, or the dashboard becomes read-only when it ends.",
  },
  restricted: {
    tone: "danger",
    title: "Your dashboard is read-only",
    text: "Your plan has lapsed, so new offers and announcements are paused. You can still approve visits and redeem rewards. Renew to switch everything back on.",
  },
} as const satisfies Record<string, PlanBanner>;

/** The plan's type and expiry, as the banner and the Settings plan card read them (P2-10). */
export type PlanDatesView = { type: "monthly" | "lifetime"; expiresOn: string | null };

const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? "" : "s"}`;

/**
 * The owner's banner for this plan state, or null (P2-10 adds the dates). Pass the **effective** status
 * (`effectiveShopStatus`), the plan and the UK day; without a dated plan the state's general words show. Owner
 * only: the plan is the owner's (PRODUCT §2 "plan view"), decided on the server so staff never receive it.
 */
export function planBanner(
  status: string,
  role: "owner" | "staff",
  dated?: { plan: PlanDatesView | null; today: string },
): PlanBanner | null {
  if (role !== "owner" || !(status in PLAN_BANNERS)) return null;
  const base = PLAN_BANNERS[status as keyof typeof PLAN_BANNERS];
  const expiresOn = dated?.plan?.type === "monthly" ? dated.plan.expiresOn : null;
  if (!dated || expiresOn === null) return base;
  const ends = formatIsoDay(expiresOn);
  const left = daysBetween(dated.today, expiresOn);
  if (status === "expiring" && left >= 0) {
    return {
      ...base,
      title: left === 0 ? "Your plan ends today" : `Your plan ends on ${ends}`,
      text:
        left === 0
          ? "Renew today to keep offers, announcements and your listing running."
          : `${plural(left, "day")} left. Renew before then to keep offers, announcements and your listing running.`,
    };
  }
  if (status === "grace" && left < 0) {
    const readOnlyFrom = formatIsoDay(addDays(expiresOn, PLAN_WINDOWS.graceDays + 1));
    return {
      ...base,
      title: `Your plan ended on ${ends}`,
      text: `You're in the grace period: everything still works. Renew now, or the dashboard becomes read-only from ${readOnlyFrom}.`,
    };
  }
  if (status === "restricted" && left < 0) {
    return {
      ...base,
      text: `Your plan ended on ${ends}, so new offers and announcements are paused. You can still approve visits and redeem rewards. Renew to switch everything back on.`,
    };
  }
  return base;
}
