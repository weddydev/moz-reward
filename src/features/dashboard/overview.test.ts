import { describe, expect, it } from "vitest";
import { londonDays } from "@/lib/dashboard/kpis";
import { overviewView, PLAN_BANNERS, planBanner } from "./overview";

const NOW = new Date("2026-11-28T12:00:00Z"); // Saturday; the week began Monday 23 Nov
const days = londonDays(NOW);

const totals = new Map([
  ["2026-11-22", { visits: 3, gold: 300, joins: 4, claims: 1 }], // Sunday of last week
  ["2026-11-23", { visits: 5, gold: 500, joins: 1, claims: 0 }],
  ["2026-11-27", { visits: 34, gold: 2_850, joins: 2, claims: 2 }],
  ["2026-11-28", { visits: 42, gold: 3_360, joins: 3, claims: 4 }],
]);

describe("[P2-01] overviewView", () => {
  it("[P2-01] builds the four KPIs with 7-point series and changes vs yesterday", () => {
    const view = overviewView({ days, totals, now: NOW });
    expect(view.kpis.map((k) => k.key)).toEqual(["visits", "gold", "joins", "claims"]);
    const [visits, gold, joins, claims] = view.kpis;
    expect(visits).toMatchObject({
      label: "Visits today",
      value: "42",
      series: [3, 5, 0, 0, 0, 34, 42],
      change: { text: "+24% vs yesterday", direction: "up" },
    });
    expect(gold).toMatchObject({ label: "Gold issued today", value: "3,360" });
    expect(gold?.change).toEqual({ text: "+18% vs yesterday", direction: "up" });
    // New customers this week: Monday 23 Nov to today, not last Sunday.
    expect(joins).toMatchObject({ label: "New customers this week", value: "6" });
    expect(joins?.series).toEqual([4, 1, 0, 0, 0, 2, 3]);
    expect(joins?.change).toBeUndefined();
    // Offers arrive in P3: zero, flat.
    expect(claims).toMatchObject({ label: "Offers claimed today", value: "4" });
    expect(claims?.change?.text).toBe("+100% vs yesterday");
    expect(claims?.series).toEqual([1, 0, 0, 0, 0, 2, 4]);
  });

  it("[P2-01] gives the weekly chart one bar per day, labelled by weekday, today last", () => {
    const view = overviewView({ days, totals, now: NOW });
    expect(view.chart.map((b) => b.label)).toEqual([
      "Sun",
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ]);
    expect(view.chart.map((b) => b.value)).toEqual([3, 5, 0, 0, 0, 34, 42]);
    expect(view.chart.at(-1)?.today).toBe(true);
    expect(view.chart.at(-1)?.title).toBe("Sat 28 Nov: 42 visits");
    expect(view.chart[1]?.title).toBe("Mon 23 Nov: 5 visits");
  });

  it("[P2-01] shows zeros, flat lines and no change for a shop with no activity", () => {
    const view = overviewView({ days, totals: new Map(), now: NOW });
    for (const kpi of view.kpis) {
      expect(kpi.value).toBe("0");
      expect(kpi.series).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect(kpi.change).toBeUndefined();
    }
    expect(view.chart.every((b) => b.value === 0)).toBe(true);
    expect(view.weekVisits).toBe(0);
  });

  it("[P2-01] says when today is down or level with yesterday", () => {
    const down = overviewView({
      days,
      totals: new Map([
        ["2026-11-27", { visits: 40, gold: 100, joins: 0, claims: 0 }],
        ["2026-11-28", { visits: 30, gold: 100, joins: 0, claims: 0 }],
      ]),
      now: NOW,
    });
    expect(down.kpis[0]?.change).toEqual({ text: "−25% vs yesterday", direction: "down" });
    expect(down.kpis[1]?.change).toEqual({ text: "Same as yesterday", direction: "flat" });
  });

  it("[P2-01] shows a reversal-heavy day's net gold as it is", () => {
    const view = overviewView({
      days,
      totals: new Map([["2026-11-28", { visits: 0, gold: -120, joins: 0, claims: 0 }]]),
      now: NOW,
    });
    expect(view.kpis[1]?.value).toBe("−120");
  });
});

describe("[P2-01] planBanner", () => {
  it("[P2-01] has a banner only for expiring, grace and restricted plans", () => {
    expect(Object.keys(PLAN_BANNERS).sort()).toEqual(["expiring", "grace", "restricted"]);
    for (const status of ["pending", "active", "suspended", "closed"] as const) {
      expect(planBanner(status, "owner")).toBeNull();
    }
    expect(planBanner("expiring", "owner")?.tone).toBe("warning");
    expect(planBanner("grace", "owner")?.tone).toBe("warning");
    expect(planBanner("restricted", "owner")?.tone).toBe("danger");
  });

  it("[P2-01] never shows the plan banner to staff (the plan is the owner's, PRODUCT §2)", () => {
    for (const status of ["expiring", "grace", "restricted"] as const) {
      expect(planBanner(status, "staff")).toBeNull();
    }
  });

  it("[P2-01] tells a restricted owner that approvals and redemptions still work", () => {
    expect(planBanner("restricted", "owner")?.text).toMatch(/approve visits and redeem rewards/i);
  });
});

describe("[P2-10] planBanner with the plan's dates", () => {
  const monthly = (expiresOn: string) => ({ type: "monthly" as const, expiresOn });

  it("[P2-10] expiring: the end date and the days left (plural, one day, the last day)", () => {
    const b = planBanner("expiring", "owner", { plan: monthly("2026-12-17"), today: "2026-12-07" });
    expect(b).toMatchObject({ tone: "warning", title: "Your plan ends on 17 Dec 2026" });
    expect(b?.text).toMatch(/^10 days left\. Renew before then/);
    expect(
      planBanner("expiring", "owner", { plan: monthly("2026-12-17"), today: "2026-12-16" })?.text,
    ).toMatch(/^1 day left\./);
    expect(
      planBanner("expiring", "owner", { plan: monthly("2026-12-17"), today: "2026-12-17" })?.title,
    ).toBe("Your plan ends today");
  });

  it("[P2-10] grace: when it ended and the first read-only day (expiry + 8 UK days)", () => {
    const b = planBanner("grace", "owner", { plan: monthly("2026-12-17"), today: "2026-12-20" });
    expect(b).toMatchObject({ tone: "warning", title: "Your plan ended on 17 Dec 2026" });
    expect(b?.text).toContain("read-only from 25 Dec 2026");
  });

  it("[P2-10] grace across the clock change: read-only from the right UK day", () => {
    // Expiry 22 Oct 2026; the clocks go back on 25 Oct. Grace runs 23–29 Oct, read-only from 30 Oct.
    const b = planBanner("grace", "owner", { plan: monthly("2026-10-22"), today: "2026-10-26" });
    expect(b?.text).toContain("read-only from 30 Oct 2026");
  });

  it("[P2-10] restricted: the read-only title, the end date and what still works", () => {
    const b = planBanner("restricted", "owner", {
      plan: monthly("2026-12-17"),
      today: "2026-12-30",
    });
    expect(b).toMatchObject({ tone: "danger", title: "Your dashboard is read-only" });
    expect(b?.text).toMatch(/^Your plan ended on 17 Dec 2026,/);
    expect(b?.text).toMatch(/approve visits and redeem rewards/);
  });

  it("[P2-10] lifetime, no plan, or staff: the general words or nothing", () => {
    const today = "2026-12-07";
    expect(planBanner("expiring", "owner", { plan: null, today })).toEqual(PLAN_BANNERS.expiring);
    expect(
      planBanner("restricted", "owner", { plan: { type: "lifetime", expiresOn: null }, today }),
    ).toEqual(PLAN_BANNERS.restricted);
    expect(planBanner("active", "owner", { plan: monthly("2027-02-01"), today })).toBeNull();
    expect(planBanner("grace", "staff", { plan: monthly("2026-12-01"), today })).toBeNull();
  });
});
