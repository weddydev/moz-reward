import { describe, expect, it } from "vitest";
import {
  analyticsReport,
  analyticsWindow,
  type DailyCounts,
  EMPTY_DAY,
} from "@/lib/dashboard/analytics";
import { analyticsView, linePoints, niceMax, tickIndexes } from "./view";

const day = (over: Partial<DailyCounts>): DailyCounts => ({ ...EMPTY_DAY, ...over });

describe("[P2-07] analytics view", () => {
  it("[P2-07] axis ticks: every day for 7, about six for 30 and 90, first and last always", () => {
    expect(tickIndexes(7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(tickIndexes(30)).toEqual([0, 6, 12, 17, 23, 29]);
    expect(tickIndexes(90)).toEqual([0, 18, 36, 53, 71, 89]);
    expect(tickIndexes(90, 3)).toEqual([0, 45, 89]);
    expect(tickIndexes(7, 4)).toEqual([0, 2, 4, 6]);
    expect(tickIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(tickIndexes(0)).toEqual([]);
    expect(tickIndexes(1)).toEqual([0]);
  });

  it("[P2-16] September days read `Sep`, never ICU's `Sept` (heading, titles)", () => {
    const { days } = analyticsWindow(new Date("2026-09-10T10:00:00Z"), 7);
    const report = analyticsReport({
      days,
      daily: new Map([["2026-09-04", day({ visits: 2 })]]),
      membersAtStart: 0,
      range: { visitors: 0, returning: 0 },
    });
    const v = analyticsView(report, 7);
    expect(v.heading).toBe("Last 7 days: 4 Sep 2026 to 10 Sep 2026, UK time.");
    expect(v.visits.points[0]?.title).toBe("Fri 4 Sep: 2 visits");
    expect(JSON.stringify(v)).not.toContain("Sept");
  });

  it("[P2-07] KPIs, titles and the heading in UK copy", () => {
    const { days } = analyticsWindow(new Date("2026-11-30T10:00:00Z"), 7);
    const report = analyticsReport({
      days,
      daily: new Map([
        ["2026-11-29", day({ visits: 1200, visitors: 3, returning: 1, gold: 4500, joins: 1 })],
        ["2026-11-30", day({ visits: 1, visitors: 1, returning: 1, gold: -120, redeemed: 1 })],
      ]),
      membersAtStart: 10,
      range: { visitors: 3, returning: 2 },
    });
    const v = analyticsView(report, 7);
    expect(v.heading).toBe("Last 7 days: 24 Nov 2026 to 30 Nov 2026, UK time.");
    expect(v.kpis.map((k) => [k.key, k.value, k.note])).toEqual([
      ["visits", "1,201", "3 members visited"],
      ["repeat", "67%", "2 of 3 visitors came back"],
      ["gold", "4,380", "Earned and bonus gold, less reversals"],
      ["redeemed", "1", "Confirmed by your team"],
      ["joins", "1", "+10% members (11 now)"],
      ["claims", "0", "Offers claimed by members"],
    ]);
    expect(v.visits.points.at(-1)).toMatchObject({ title: "Mon 30 Nov: 1 visit", value: 1 });
    expect(v.gold.points.at(-1)?.title).toBe("Mon 30 Nov: −120 gold");
    expect(v.claims.empty).toBe(true);
    expect(v.quiet).toBe(false);
  });

  it("[P2-07] a shop with nothing yet: quiet page, zeros, no NaN anywhere", () => {
    const { days } = analyticsWindow(new Date("2026-11-30T10:00:00Z"), 30);
    const v = analyticsView(
      analyticsReport({
        days,
        daily: new Map(),
        membersAtStart: 0,
        range: { visitors: 0, returning: 0 },
      }),
      30,
    );
    expect(v.quiet).toBe(true);
    expect(v.kpis.find((k) => k.key === "repeat")).toMatchObject({
      value: "0%",
      note: "No visitors yet",
    });
    expect(v.kpis.find((k) => k.key === "joins")?.note).toBe("0 members now");
    expect(JSON.stringify(v)).not.toContain("NaN");
    expect(v.visits.points).toHaveLength(30);
  });

  it("[P2-07] line geometry stays inside the box; niceMax rounds up to a readable top", () => {
    expect(linePoints([0, 50, 100], 100)).toBe("0.00,100.00 50.00,50.00 100.00,0.00");
    expect(linePoints([5], 10)).toBe("50.00,50.00");
    expect(linePoints([3, -2, Number.NaN], 0)).toBe("0.00,100.00 50.00,100.00 100.00,100.00");
    expect(linePoints([200], 100)).toBe("50.00,0.00");
    expect(linePoints([], 10)).toBe("");
    expect([
      niceMax([]),
      niceMax([0]),
      niceMax([7]),
      niceMax([13]),
      niceMax([240]),
      niceMax([3001]),
    ]).toEqual([0, 0, 10, 20, 250, 5000]);
  });

  it("[DI-03] a shop outside the UK reads its days as London time, never 'UK' (the days are UK days, T-31)", () => {
    const { days } = analyticsWindow(new Date("2026-09-10T10:00:00Z"), 7);
    const report = analyticsReport({
      days,
      daily: new Map(),
      membersAtStart: 0,
      range: { visitors: 0, returning: 0 },
    });
    expect(analyticsView(report, 7, "SA").heading).toBe(
      "Last 7 days: 4 Sep 2026 to 10 Sep 2026, London time.",
    );
    expect(analyticsView(report, 7, "GB").heading).toBe(
      "Last 7 days: 4 Sep 2026 to 10 Sep 2026, UK time.",
    );
    expect(JSON.stringify(analyticsView(report, 7, "PK"))).not.toMatch(/\bUK\b/);
  });
});
