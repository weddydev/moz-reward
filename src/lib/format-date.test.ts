import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatMonthYear, formatTime, londonDay } from "./format-date";

describe("[P0-06] UK date formatting (CLAUDE.md §5: `7 Nov 2026`, 24h)", () => {
  it("formats dates as day, short month, year in UK time", () => {
    expect(formatDate(new Date("2026-11-07T12:00:00Z"))).toBe("7 Nov 2026");
    expect(formatDate(new Date("2026-09-15T12:00:00Z"))).toBe("15 Sep 2026"); // not ICU's "Sept"
  });

  it("uses London time across the day boundary and in summer time", () => {
    expect(formatDate(new Date("2026-07-01T23:30:00Z"))).toBe("2 Jul 2026"); // 00:30 BST
    expect(formatDateTime(new Date("2026-07-01T23:30:00Z"))).toBe("2 Jul 2026, 00:30");
    expect(formatDateTime(new Date("2026-12-01T17:05:00Z"))).toBe("1 Dec 2026, 17:05"); // GMT
  });
});

describe("[P0-13] londonDay: daily counters reset at UK midnight", () => {
  it("uses the UK calendar day in BST and GMT", () => {
    expect(londonDay(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02"); // 00:30 BST
    expect(londonDay(new Date("2026-07-01T22:59:00Z"))).toBe("2026-07-01"); // 23:59 BST
    expect(londonDay(new Date("2026-12-01T23:59:00Z"))).toBe("2026-12-01"); // GMT
    expect(londonDay(new Date("2027-01-09T00:00:00Z"))).toBe("2027-01-09");
  });
});

describe("[P1-11] formatTime: the pending request's time of day", () => {
  it("is UK time, 24-hour, across BST", () => {
    expect(formatTime(new Date("2026-01-15T16:05:00Z"))).toBe("16:05");
    expect(formatTime(new Date("2026-07-15T16:05:00Z"))).toBe("17:05");
    expect(formatTime(new Date("2026-07-14T23:30:00Z"))).toBe("00:30");
  });
});

describe("[P1-14] formatMonthYear: the member card's since line", () => {
  it("[P1-14] is UK month and year, the London month at a month boundary", () => {
    expect(formatMonthYear(new Date("2026-11-07T12:00:00Z"))).toBe("Nov 2026");
    // 31 May 23:30 UTC is already 1 June in London (BST).
    expect(formatMonthYear(new Date("2026-05-31T23:30:00Z"))).toBe("Jun 2026");
  });
});

describe("[P2-16] UK calendar days for charts: fixed month and weekday names (never ICU's `Sept`)", () => {
  it("[P2-16] gives `4 Sep`, `Fri 4 Sep` and `4 Sep 2026` for a September day", async () => {
    const { formatIsoDay, formatIsoDayMonth, formatIsoWeekdayDay } = await import("./format-date");
    expect(formatIsoDayMonth("2026-09-04")).toBe("4 Sep");
    expect(formatIsoWeekdayDay("2026-09-04")).toBe("Fri 4 Sep");
    expect(formatIsoDay("2026-09-04")).toBe("4 Sep 2026");
    expect(formatIsoWeekdayDay("2026-03-29")).toBe("Sun 29 Mar");
  });
});

describe("[DI-03] dates and times on a shop's own clock", () => {
  const at = new Date("2026-12-31T21:30:00Z");
  it("gives the country's date and time; the UK's without one", () => {
    expect(formatDateTime(at, "SA")).toBe("1 Jan 2027, 00:30");
    expect(formatTime(at, "IN")).toBe("03:00");
    expect(formatDate(at, "PK")).toBe("1 Jan 2027");
    expect(formatDateTime(at, "GB")).toBe(formatDateTime(at));
    expect(formatDateTime(at)).toBe("31 Dec 2026, 21:30");
  });
});
