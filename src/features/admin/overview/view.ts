import { type ChartPoint, fmt, longDay } from "@/features/analytics/view";
import { canSeeSection, type OverviewAggregates, type OverviewRole } from "@/lib/admin-overview";
import { formatDate } from "@/lib/format-date";
import { REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";

/**
 * The admin Overview's view model (screen 19; P2-15 plan §6, §10; design check LOW 2): built on the server from the
 * role-masked numbers, holding only the sections the role may see, so client components never receive a hidden
 * section (not even as zero). Pure, for its unit test.
 */

export type OverviewKpi = { key: string; label: string; value: string; trend?: number[] };

export type OverviewAlert = {
  key: string;
  text: string;
  href: string;
  tone: "danger" | "warning";
};

export type OverviewApplicationRow = {
  id: string;
  business: string;
  town: string;
  plan: string;
  applied: string;
};

/** P4-08: open fraud flags by severity (the tile links to the monitor's list, filtered). */
export type OverviewFraud = {
  total: string;
  href: string;
  rows: { key: "high" | "medium" | "low"; label: string; value: string; href: string }[];
};

export type OverviewView = {
  kpis: OverviewKpi[];
  /** Null when the role has no alert kind: the card isn't drawn. */
  alerts: OverviewAlert[] | null;
  /** Null when the role may not read applications. */
  applications: OverviewApplicationRow[] | null;
  activity: { points: ChartPoint[]; total: string; empty: boolean };
  regions: { rows: { area: string; shops: string; n: number }[]; max: number; empty: boolean };
  /** Null when the role doesn't open the fraud monitor (finance). */
  fraud: OverviewFraud | null;
};

export type OverviewInput = {
  role: OverviewRole;
  aggregates: OverviewAggregates;
  applications:
    | { id: string; businessName: string; town: string | null; plan: string; createdAt: Date }[]
    | null;
  /** The owner's worker row (System page rule: stale after 180 s); null for other roles. */
  worker: { stale: boolean; text: string } | null;
};

const plural = (n: number, one: string, many: string): string =>
  `${fmt(n)} ${n === 1 ? one : many}`;

function alertsFor(input: OverviewInput): OverviewAlert[] | null {
  const { role, aggregates: a } = input;
  const kinds =
    canSeeSection(role, "plansExpiring") ||
    canSeeSection(role, "dataRequests") ||
    canSeeSection(role, "recoveries") ||
    canSeeSection(role, "system") ||
    canSeeSection(role, "moderation");
  if (!kinds) return null;
  const out: OverviewAlert[] = [];
  const add = (
    n: number | null,
    alert: Omit<OverviewAlert, "text">,
    text: (n: number) => string,
  ) => {
    if (n !== null && n > 0) out.push({ ...alert, text: text(n) });
  };
  if (canSeeSection(role, "system")) {
    if (input.worker?.stale) {
      out.push({ key: "worker", text: input.worker.text, href: "/admin/system", tone: "danger" });
    }
    add(
      a.failedJobs,
      { key: "failed-jobs", href: "/admin/system", tone: "danger" },
      (n) => `${plural(n, "failed job", "failed jobs")} to retry or discard`,
    );
    add(a.integrityOpen, { key: "integrity", href: "/admin/system", tone: "danger" }, (n) =>
      plural(n, "open data-integrity issue", "open data-integrity issues"),
    );
  }
  if (canSeeSection(role, "moderation")) {
    // P4-04 plan §8: each links to the queue's own filter.
    add(
      a.moderationBreached,
      { key: "moderation-breached", href: "/admin/moderation?sla=breached", tone: "danger" },
      (n) =>
        `${plural(n, "moderation item is", "moderation items are")} past the ${String(REPORT_REVIEW_HOURS)}-hour review time`,
    );
    add(
      a.moderationOpen,
      { key: "moderation-open", href: "/admin/moderation", tone: "warning" },
      (n) => `${plural(n, "item waits", "items wait")} in the moderation queue`,
    );
    add(
      a.appealsWaiting,
      { key: "appeals", href: "/admin/moderation?tab=appeals", tone: "warning" },
      (n) => `${plural(n, "appeal waits", "appeals wait")} for a moderator`,
    );
  }
  if (canSeeSection(role, "dataRequests")) {
    const requests = "/admin/customers/requests";
    add(
      a.dataRequestsOverdue,
      { key: "data-overdue", href: requests, tone: "danger" },
      (n) => `${plural(n, "data request is", "data requests are")} overdue`,
    );
    add(
      a.dataRequestsDue,
      { key: "data-due", href: requests, tone: "warning" },
      (n) => `${plural(n, "data request is", "data requests are")} due within 7 days`,
    );
  }
  if (canSeeSection(role, "recoveries")) {
    add(
      a.recoveriesWaiting,
      { key: "recoveries", href: "/admin/customers/requests", tone: "warning" },
      (n) => `${plural(n, "account recovery waits", "account recoveries wait")} for a second admin`,
    );
  }
  if (canSeeSection(role, "plansExpiring")) {
    add(
      a.plansExpiring,
      { key: "plans", href: "/admin/plans", tone: "warning" },
      (n) => `${plural(n, "plan expires", "plans expire")} in the next 14 days`,
    );
  }
  return out;
}

const SEVERITY_LABEL = { high: "High", medium: "Medium", low: "Low" } as const;

function fraudFor(input: OverviewInput): OverviewFraud | null {
  const open = input.aggregates.fraudOpen;
  if (!canSeeSection(input.role, "fraud") || !open) return null;
  return {
    total: fmt(open.high + open.medium + open.low),
    href: "/admin/fraud",
    rows: (["high", "medium", "low"] as const).map((key) => ({
      key,
      label: SEVERITY_LABEL[key],
      value: fmt(open[key]),
      href: `/admin/fraud?severity=${key}`,
    })),
  };
}

export function overviewView(input: OverviewInput): OverviewView {
  const { role, aggregates: a } = input;
  const days = a.activity;
  const week = days.slice(-7).map((d) => d.visits);
  const visits30 = days.reduce((sum, d) => sum + d.visits, 0);
  const top = a.regions.top.map((r) => ({
    area: r.area,
    shops: plural(r.shops, "shop", "shops"),
    n: r.shops,
  }));
  const rows =
    a.regions.other > 0
      ? [
          ...top,
          { area: "Other", shops: plural(a.regions.other, "shop", "shops"), n: a.regions.other },
        ]
      : top;
  return {
    kpis: [
      { key: "shops-active", label: "Active shops", value: fmt(a.kpis.shopsActive) },
      {
        key: "shops-held",
        label: "Restricted / suspended",
        value: `${fmt(a.kpis.shopsRestricted)} / ${fmt(a.kpis.shopsSuspended)}`,
      },
      { key: "members", label: "Members", value: fmt(a.kpis.members) },
      { key: "visits", label: "Visits, last 7 days", value: fmt(a.kpis.visits7d), trend: week },
      { key: "gold", label: "Gold issued, last 7 days", value: fmt(a.kpis.gold7d) },
      {
        key: "applications",
        label: "Applications waiting",
        value: fmt(a.kpis.applicationsWaiting),
      },
    ],
    alerts: alertsFor(input),
    applications:
      canSeeSection(role, "applications") && input.applications
        ? input.applications.map((x) => ({
            id: x.id,
            business: x.businessName,
            town: x.town ?? "—",
            plan: x.plan === "lifetime" ? "Lifetime" : "Monthly",
            applied: formatDate(x.createdAt),
          }))
        : null,
    activity: {
      points: days.map((d) => ({
        date: d.date,
        value: d.visits,
        title: `${longDay(d.date)}: ${plural(d.visits, "visit", "visits")}`,
      })),
      total: fmt(visits30),
      empty: visits30 === 0,
    },
    regions: { rows, max: Math.max(1, ...rows.map((r) => r.n)), empty: rows.length === 0 },
    fraud: fraudFor(input),
  };
}
