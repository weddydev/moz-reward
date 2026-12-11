import { describe, expect, it } from "vitest";
import { maskForRole, type OverviewAggregates, type OverviewRole } from "@/lib/admin-overview";
import { overviewView } from "./view";

const ROLES: OverviewRole[] = ["owner", "support", "moderator", "finance"];

/** Every section filled, as if a definer had leaked them all: the view must still drop what the role can't see. */
const full = (): OverviewAggregates => ({
  kpis: {
    shopsActive: 12,
    shopsRestricted: 2,
    shopsSuspended: 1,
    members: 4321,
    visits7d: 70,
    gold7d: 1500,
    applicationsWaiting: 3,
  },
  activity: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    visits: i + 1,
  })),
  regions: { top: [{ area: "NW", shops: 5 }], other: 2 },
  plansExpiring: 4,
  dataRequestsDue: 5,
  dataRequestsOverdue: 6,
  recoveriesWaiting: 7,
  failedJobs: 8,
  integrityOpen: 9,
  fraudOpen: { high: 1, medium: 2, low: 3 },
  moderationOpen: 10,
  moderationBreached: 2,
  appealsWaiting: 3,
});

const apps = [
  {
    id: "a1",
    businessName: "Brew & Bloom Café",
    town: "Camden",
    plan: "monthly",
    createdAt: new Date("2026-12-01T10:00:00Z"),
  },
];

const view = (role: OverviewRole, worker = { stale: true, text: "Worker last seen 5 Dec" }) =>
  overviewView({ role, aggregates: full(), applications: apps, worker });

const alertKeys = (role: OverviewRole): string[] => (view(role).alerts ?? []).map((a) => a.key);

describe("admin Overview view model (P2-15 plan §6, design check LOW 2)", () => {
  it("[P2-15] every role gets the KPI row, the 30-day chart and the regions", () => {
    for (const role of ROLES) {
      const v = view(role);
      expect(v.kpis.map((k) => k.key)).toEqual([
        "shops-active",
        "shops-held",
        "members",
        "visits",
        "gold",
        "applications",
      ]);
      expect(v.kpis.find((k) => k.key === "members")?.value).toBe("4,321");
      expect(v.kpis.find((k) => k.key === "visits")?.trend).toEqual([24, 25, 26, 27, 28, 29, 30]);
      expect(v.activity.points).toHaveLength(30);
      expect(v.activity.total).toBe("465");
      expect(v.regions.rows.map((r) => r.area)).toEqual(["NW", "Other"]);
    }
  });

  it("[P2-15] owner: every alert kind (system ones first) and the applications", () => {
    expect(alertKeys("owner")).toEqual([
      "worker",
      "failed-jobs",
      "integrity",
      "moderation-breached",
      "moderation-open",
      "appeals",
      "data-overdue",
      "data-due",
      "recoveries",
      "plans",
    ]);
    expect(view("owner").applications).toEqual([
      {
        id: "a1",
        business: "Brew & Bloom Café",
        town: "Camden",
        plan: "Monthly",
        applied: "1 Dec 2026",
      },
    ]);
  });

  it("[P2-15] support: data requests and recoveries only, plus applications; no system or plan alert", () => {
    expect(alertKeys("support")).toEqual(["data-overdue", "data-due", "recoveries"]);
    expect(view("support").applications).toHaveLength(1);
  });

  it("[P2-15] finance: expiring plans only, plus applications", () => {
    expect(alertKeys("finance")).toEqual(["plans"]);
    expect(view("finance").applications).toHaveLength(1);
  });

  it("[P4-04] moderator: the moderation alerts only (queue, past 48 hours, appeals), linked to the queue's filters; no applications", () => {
    const v = view("moderator");
    expect(v.alerts).toEqual([
      {
        key: "moderation-breached",
        text: "2 moderation items are past the 48-hour review time",
        href: "/admin/moderation?sla=breached",
        tone: "danger",
      },
      {
        key: "moderation-open",
        text: "10 items wait in the moderation queue",
        href: "/admin/moderation",
        tone: "warning",
      },
      {
        key: "appeals",
        text: "3 appeals wait for a moderator",
        href: "/admin/moderation?tab=appeals",
        tone: "warning",
      },
    ]);
    expect(v.applications).toBeNull();
    expect(JSON.stringify(v)).not.toContain("Brew & Bloom");
  });

  it("[P4-04] support and finance never get a moderation alert; one of each reads singular", () => {
    expect(alertKeys("support")).not.toContain("moderation-open");
    expect(alertKeys("finance")).not.toContain("appeals");
    const one: OverviewAggregates = {
      ...full(),
      moderationOpen: 1,
      moderationBreached: 1,
      appealsWaiting: 1,
    };
    const v = overviewView({
      role: "moderator",
      aggregates: one,
      applications: null,
      worker: null,
    });
    expect(v.alerts?.map((a) => a.text)).toEqual([
      "1 moderation item is past the 48-hour review time",
      "1 item waits in the moderation queue",
      "1 appeal waits for a moderator",
    ]);
  });

  it("[P2-15] masking drops each hidden section to NULL before the view (the definer's rule again)", () => {
    expect(maskForRole("moderator", full())).toMatchObject({
      plansExpiring: null,
      dataRequestsDue: null,
      dataRequestsOverdue: null,
      recoveriesWaiting: null,
      failedJobs: null,
      integrityOpen: null,
      moderationOpen: 10,
    });
    expect(maskForRole("finance", full())).toMatchObject({
      plansExpiring: 4,
      failedJobs: null,
      moderationOpen: null,
      moderationBreached: null,
      appealsWaiting: null,
    });
    expect(maskForRole("support", full())).toMatchObject({
      plansExpiring: null,
      recoveriesWaiting: 7,
      integrityOpen: null,
      appealsWaiting: null,
    });
    expect(maskForRole("owner", full())).toEqual(full());
  });

  it("[P4-08] the fraud section is the fraud monitor's admins' (owner, support, moderator), never finance's", () => {
    for (const role of ["owner", "support", "moderator"] as const)
      expect(maskForRole(role, full()).fraudOpen).toEqual({ high: 1, medium: 2, low: 3 });
    expect(maskForRole("finance", full()).fraudOpen).toBeNull();
  });

  it("[P4-08] the Fraud flags tile: open flags by severity, each linking to the list filtered; none for finance", () => {
    for (const role of ["owner", "support", "moderator"] as const) {
      expect(view(role).fraud).toEqual({
        total: "6",
        href: "/admin/fraud",
        rows: [
          { key: "high", label: "High", value: "1", href: "/admin/fraud?severity=high" },
          { key: "medium", label: "Medium", value: "2", href: "/admin/fraud?severity=medium" },
          { key: "low", label: "Low", value: "3", href: "/admin/fraud?severity=low" },
        ],
      });
    }
    expect(view("finance").fraud).toBeNull();
    // A leaked section is dropped by the role table even when the numbers arrive.
    expect(
      overviewView({ role: "finance", aggregates: full(), applications: null, worker: null }).fraud,
    ).toBeNull();
    const none = overviewView({
      role: "moderator",
      aggregates: { ...full(), fraudOpen: { high: 0, medium: 0, low: 0 } },
      applications: null,
      worker: null,
    });
    expect(none.fraud?.total).toBe("0");
  });

  it("[P2-15] empty platform: zeros, no alert rows, an empty chart and no regions (empty states)", () => {
    const empty: OverviewAggregates = {
      ...full(),
      kpis: { ...full().kpis, shopsActive: 0, members: 0, visits7d: 0, gold7d: 0 },
      activity: full().activity.map((d) => ({ ...d, visits: 0 })),
      regions: { top: [], other: 0 },
      plansExpiring: 0,
      dataRequestsDue: 0,
      dataRequestsOverdue: 0,
      recoveriesWaiting: 0,
      failedJobs: 0,
      integrityOpen: 0,
      moderationOpen: 0,
      moderationBreached: 0,
      appealsWaiting: 0,
    };
    const v = overviewView({
      role: "owner",
      aggregates: empty,
      applications: [],
      worker: { stale: false, text: "Worker running" },
    });
    expect(v.alerts).toEqual([]);
    expect(v.applications).toEqual([]);
    expect(v.activity.empty).toBe(true);
    expect(v.regions.empty).toBe(true);
  });

  it("[P2-15] one of a kind reads singular", () => {
    const one: OverviewAggregates = {
      ...full(),
      failedJobs: 1,
      recoveriesWaiting: 1,
      plansExpiring: 1,
    };
    const v = overviewView({ role: "owner", aggregates: one, applications: [], worker: null });
    const text = (key: string) => v.alerts?.find((a) => a.key === key)?.text;
    expect(text("failed-jobs")).toBe("1 failed job to retry or discard");
    expect(text("recoveries")).toBe("1 account recovery waits for a second admin");
    expect(text("plans")).toBe("1 plan expires in the next 14 days");
  });
});
