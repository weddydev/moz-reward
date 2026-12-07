import { describe, expect, it } from "vitest";
import {
  WEEKLY_EMAIL_HOUR,
  WEEKLY_EMAIL_STATES,
  weeklyEmailDays,
  weeklyEmailDeferUntil,
  weeklyEmailDue,
  weeklyEmailRangeLabel,
  weeklyEmailShopEligible,
  weeklyEmailStale,
  weeklyEmailWeek,
  weeklyEmailWeekOf,
} from "./weekly-owner-email";

describe("[P3-12] weekly owner email: the KPI week in UK time", () => {
  it("a run on Monday 7 Dec 2026 09:00 covers Mon 30 Nov 00:00 → Mon 7 Dec 00:00 (GMT)", () => {
    const w = weeklyEmailWeek(new Date("2026-12-07T09:00:00Z"));
    expect(w.weekOf).toBe("2026-11-30");
    expect(w.from.toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(w.dueAt.toISOString()).toBe("2026-12-07T09:00:00.000Z");
    // Stale once the next Monday's batch is due.
    expect(w.expiresAt.toISOString()).toBe("2026-12-14T09:00:00.000Z");
  });

  it("the week across the spring change (Sun 29 Mar 2026) is 167 hours; the run is 09:00 BST", () => {
    const w = weeklyEmailWeek(new Date("2026-03-30T08:00:00Z"));
    expect(w.weekOf).toBe("2026-03-23");
    expect(w.from.toISOString()).toBe("2026-03-23T00:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(w.to.getTime() - w.from.getTime()).toBe(167 * 3_600_000);
    expect(w.dueAt.toISOString()).toBe("2026-03-30T08:00:00.000Z");
  });

  it("the week across the autumn change (Sun 25 Oct 2026) is 169 hours", () => {
    const w = weeklyEmailWeek(new Date("2026-10-26T09:00:00Z"));
    expect(w.weekOf).toBe("2026-10-19");
    expect(w.from.toISOString()).toBe("2026-10-18T23:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(w.to.getTime() - w.from.getTime()).toBe(169 * 3_600_000);
    expect(w.expiresAt.toISOString()).toBe("2026-11-02T09:00:00.000Z");
  });

  it("Sunday 23:59:59 UK still belongs to the week before; Monday 00:00:00 starts the next", () => {
    expect(weeklyEmailWeek(new Date("2026-12-06T23:59:59Z")).weekOf).toBe("2026-11-23");
    expect(weeklyEmailWeek(new Date("2026-12-07T00:00:00Z")).weekOf).toBe("2026-11-30");
  });

  it("a run later in the week (a restart on Wednesday) still reports the last full week", () => {
    expect(weeklyEmailWeek(new Date("2026-12-09T15:00:00Z")).weekOf).toBe("2026-11-30");
    expect(WEEKLY_EMAIL_HOUR).toBe(9);
  });
});

describe("[P3-12] weekly owner email: which shops get it", () => {
  it("every state except pending, suspended and closed, with the Settings toggle on (C-131)", () => {
    for (const s of ["active", "expiring", "grace", "restricted"] as const) {
      expect(weeklyEmailShopEligible({ status: s, weeklyEmail: true })).toBe(true);
      expect(weeklyEmailShopEligible({ status: s, weeklyEmail: false })).toBe(false);
    }
    for (const s of ["pending", "suspended", "closed"] as const) {
      expect(weeklyEmailShopEligible({ status: s, weeklyEmail: true })).toBe(false);
    }
  });
});

describe("[P3-12] weekly owner email: deferral and expiry (ARCHITECTURE §10)", () => {
  it("a deferred weekly mail waits until 09:00 UK the next day (BST and GMT)", () => {
    expect(weeklyEmailDeferUntil(new Date("2026-12-07T09:30:00Z")).toISOString()).toBe(
      "2026-12-08T09:00:00.000Z",
    );
    // Sat 28 Mar 2026 GMT → Sun 29 Mar is the spring change: 09:00 BST = 08:00Z.
    expect(weeklyEmailDeferUntil(new Date("2026-03-28T12:00:00Z")).toISOString()).toBe(
      "2026-03-29T08:00:00.000Z",
    );
    // 23:59:59 UK still rolls to the next day's 09:00; 00:00:00 rolls to the day after.
    expect(weeklyEmailDeferUntil(new Date("2026-12-07T23:59:59Z")).toISOString()).toBe(
      "2026-12-08T09:00:00.000Z",
    );
    expect(weeklyEmailDeferUntil(new Date("2026-12-08T00:00:00Z")).toISOString()).toBe(
      "2026-12-09T09:00:00.000Z",
    );
  });

  it("stale from the next Monday 09:00 UK: dropped for that week, never sent a week late", () => {
    const { expiresAt } = weeklyEmailWeek(new Date("2026-12-07T09:00:00Z"));
    expect(weeklyEmailStale(expiresAt, new Date("2026-12-14T08:59:59Z"))).toBe(false);
    expect(weeklyEmailStale(expiresAt, new Date("2026-12-14T09:00:00Z"))).toBe(true);
  });
});

describe("[P3-12] weekly owner email: when a run fans out", () => {
  it("due from Monday 09:00 UK; a run before 09:00 on Monday sends nothing yet", () => {
    expect(weeklyEmailDue(new Date("2026-12-07T08:59:59Z"))).toBe(false);
    expect(weeklyEmailDue(new Date("2026-12-07T09:00:00Z"))).toBe(true);
    // A restart later in the week still fans out the week (each mail once, by its record).
    expect(weeklyEmailDue(new Date("2026-12-13T23:59:59Z"))).toBe(true);
    // Monday 00:00:00 is a new week whose batch isn't due until 09:00.
    expect(weeklyEmailDue(new Date("2026-12-14T00:00:00Z"))).toBe(false);
  });

  it("09:00 BST after the spring change and 09:00 GMT after the autumn change", () => {
    expect(weeklyEmailDue(new Date("2026-03-30T07:59:59Z"))).toBe(false);
    expect(weeklyEmailDue(new Date("2026-03-30T08:00:00Z"))).toBe(true);
    expect(weeklyEmailDue(new Date("2026-10-26T08:59:59Z"))).toBe(false);
    expect(weeklyEmailDue(new Date("2026-10-26T09:00:00Z"))).toBe(true);
  });

  it("the states list matches the eligibility rule", () => {
    expect([...WEEKLY_EMAIL_STATES].sort()).toEqual(["active", "expiring", "grace", "restricted"]);
  });
});

describe("[P3-12] weekly owner email: the week as owners read it", () => {
  it("Monday to Sunday, UK English dates", () => {
    expect(weeklyEmailRangeLabel("2026-11-30")).toBe("30 Nov – 6 Dec 2026");
    expect(weeklyEmailRangeLabel("2026-11-02")).toBe("2 Nov – 8 Nov 2026");
    // Across the clock change and across a new year.
    expect(weeklyEmailRangeLabel("2026-10-19")).toBe("19 Oct – 25 Oct 2026");
    expect(weeklyEmailRangeLabel("2026-12-28")).toBe("28 Dec 2026 – 3 Jan 2027");
  });
});

describe("[P3-12] weekly owner email: a send's week comes from its record", () => {
  it("weeklyEmailWeekOf(weekOf) is the week the Monday run reported", () => {
    for (const at of ["2026-12-07T09:00:00Z", "2026-03-30T08:00:00Z", "2026-10-26T09:00:00Z"]) {
      const w = weeklyEmailWeek(new Date(at));
      expect(weeklyEmailWeekOf(w.weekOf)).toEqual(w);
    }
  });

  it("the seven UK days cover [from, to) exactly; the autumn Sunday is 25 hours", () => {
    const w = weeklyEmailWeekOf("2026-10-19");
    const days = weeklyEmailDays(w);
    expect(days.map((d) => d.date)).toEqual([
      "2026-10-19",
      "2026-10-20",
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25",
    ]);
    expect(days[0]?.start).toEqual(w.from);
    expect(days[6]?.end).toEqual(w.to);
    expect((days[6]?.end.getTime() ?? 0) - (days[6]?.start.getTime() ?? 0)).toBe(25 * 3_600_000);
    for (let i = 1; i < 7; i++) expect(days[i]?.start).toEqual(days[i - 1]?.end);
  });
});
