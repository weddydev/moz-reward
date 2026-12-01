import { describe, expect, it } from "vitest";
import {
  ANALYTICS_CSV_COLUMNS,
  analyticsCsv,
  analyticsReport,
  analyticsWindow,
  type DailyCounts,
  EMPTY_DAY,
  parseRange,
  repeatRate,
  runningTotals,
} from "./analytics";

const day = (over: Partial<DailyCounts>): DailyCounts => ({ ...EMPTY_DAY, ...over });

describe("[P2-07] analytics range", () => {
  it("[P2-07] accepts 7, 30 and 90; anything else is 30", () => {
    expect(parseRange("7")).toBe(7);
    expect(parseRange("30")).toBe(30);
    expect(parseRange("90")).toBe(90);
    expect(parseRange(["90", "7"])).toBe(90);
    for (const bad of [undefined, "", "abc", "365", "07.0", "-7", " 7", "1e1", 90, null]) {
      expect(parseRange(bad)).toBe(30);
    }
  });

  it("[P2-07] a range across the spring clock change has every UK day once (one 23-hour day)", () => {
    // Sun 29 Mar 2026: BST starts at 01:00 GMT.
    const { days, from, to } = analyticsWindow(new Date("2026-04-02T12:00:00Z"), 7);
    expect(days.map((d) => d.date)).toEqual([
      "2026-03-27",
      "2026-03-28",
      "2026-03-29",
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
      "2026-04-02",
    ]);
    const hours = days.map((d) => (d.end.getTime() - d.start.getTime()) / 3_600_000);
    expect(hours).toEqual([24, 24, 23, 24, 24, 24, 24]);
    expect(from.toISOString()).toBe("2026-03-27T00:00:00.000Z"); // GMT midnight
    expect(to.toISOString()).toBe("2026-04-02T23:00:00.000Z"); // BST midnight
  });

  it("[P2-07] a 90-day range across the autumn change has 90 days, one of 25 hours", () => {
    const { days } = analyticsWindow(new Date("2026-12-01T09:00:00Z"), 90);
    expect(days).toHaveLength(90);
    expect(new Set(days.map((d) => d.date)).size).toBe(90);
    const long = days.filter((d) => d.end.getTime() - d.start.getTime() === 25 * 3_600_000);
    expect(long.map((d) => d.date)).toEqual(["2026-10-25"]);
  });
});

describe("[P2-07] repeat rate and growth maths", () => {
  it("[P2-07] repeat rate is a whole percent of visitors, 0 with no visitors", () => {
    expect(repeatRate(0, 0)).toBe(0);
    expect(repeatRate(3, 0)).toBe(0);
    expect(repeatRate(1, 3)).toBe(33);
    expect(repeatRate(2, 3)).toBe(67);
    expect(repeatRate(5, 5)).toBe(100);
    expect(repeatRate(9, 5)).toBe(100); // never above 100
    expect(repeatRate(Number.NaN, 4)).toBe(0);
    expect(repeatRate(1, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("[P2-07] member totals carry forward: joins add, leaves subtract, never below 0", () => {
    expect(runningTotals(10, [0, 2, 0, 1], [0, 0, 3, 0])).toEqual([10, 12, 9, 10]);
    expect(runningTotals(0, [], [])).toEqual([]);
    expect(runningTotals(1, [0, 0], [5, 0])).toEqual([0, 0]);
  });
});

describe("[P2-07] analytics report", () => {
  const { days } = analyticsWindow(new Date("2026-11-30T10:00:00Z"), 7);

  it("[P2-07] every day of the range is present; missing days (shop younger than the range) are 0", () => {
    const daily = new Map([
      ["2026-11-29", day({ visits: 3, visitors: 2, returning: 1, gold: 300, joins: 2 })],
      ["2026-11-30", day({ visits: 1, visitors: 1, returning: 1, gold: -50, redeemed: 1 })],
    ]);
    const r = analyticsReport({
      days,
      daily,
      membersAtStart: 0,
      range: { visitors: 2, returning: 1 },
    });
    expect(r.days.map((d) => d.date)).toEqual(days.map((d) => d.date));
    expect(r.days.slice(0, 5).every((d) => d.visits === 0 && d.members === 0)).toBe(true);
    expect(r.days.map((d) => d.repeatPercent)).toEqual([0, 0, 0, 0, 0, 50, 100]);
    expect(r.days.map((d) => d.members)).toEqual([0, 0, 0, 0, 0, 2, 2]);
    expect(r.summary).toMatchObject({
      visits: 4,
      gold: 250, // a reversal day is negative: issued − reversed
      redeemed: 1,
      claims: 0,
      joins: 2,
      visitors: 2,
      returning: 1,
      repeatPercent: 50,
      membersStart: 0,
      membersEnd: 2,
      growthPercent: null, // from 0: no percentage
    });
  });

  it("[P2-07] no data at all: zeros everywhere, no NaN", () => {
    const r = analyticsReport({
      days,
      daily: new Map(),
      membersAtStart: 0,
      range: { visitors: 0, returning: 0 },
    });
    const numbers = [
      ...r.days.flatMap((d) => Object.values(d).filter((v) => typeof v === "number")),
      ...Object.values(r.summary).filter((v) => typeof v === "number"),
    ];
    expect(numbers.every((n) => n === 0)).toBe(true);
    expect(r.summary.growthPercent).toBeNull();
  });

  it("[P2-07] growth is the member count's change over the range", () => {
    const r = analyticsReport({
      days,
      daily: new Map([["2026-11-28", day({ joins: 5, leaves: 1 })]]),
      membersAtStart: 20,
      range: { visitors: 0, returning: 0 },
    });
    expect(r.summary).toMatchObject({ membersStart: 20, membersEnd: 24, growthPercent: 20 });
  });
});

describe("[P2-07] analytics CSV", () => {
  it("[P2-07] has only aggregate columns: no name, email, phone or member ID", () => {
    expect(ANALYTICS_CSV_COLUMNS).toEqual([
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
    ]);
    const header = ANALYTICS_CSV_COLUMNS.join(" ").toLowerCase();
    for (const personal of ["name", "email", "phone", "member id", "postcode", "birthday"]) {
      expect(header).not.toContain(personal);
    }
  });

  it("[P2-07] one CRLF row per day; a negative gold day stays a number", () => {
    const { days } = analyticsWindow(new Date("2026-11-30T10:00:00Z"), 7);
    const r = analyticsReport({
      days,
      daily: new Map([["2026-11-30", day({ visits: 2, visitors: 2, returning: 1, gold: -40 })]]),
      membersAtStart: 3,
      range: { visitors: 2, returning: 1 },
    });
    const lines = analyticsCsv(r.days).split("\r\n");
    expect(lines).toHaveLength(9); // header + 7 days + the empty string after the last CRLF
    expect(lines[0]).toBe(ANALYTICS_CSV_COLUMNS.join(","));
    expect(lines[1]).toBe("2026-11-24,0,0,0,0,0,0,0,0,0,3");
    expect(lines[7]).toBe("2026-11-30,2,2,1,50,-40,0,0,0,0,3");
    expect(lines[8]).toBe("");
  });
});
