import { describe, expect, it } from "vitest";
import {
  AGE_MAX_YEARS,
  ageAnswer,
  birthYearOptions,
  isAdultByMonth,
  londonYearMonth,
  monthName,
} from "./age";

/** 10 Dec 2026 in London: the brief's reference day. */
const DEC_2026 = { year: 2026, month: 12 } as const;

describe("[P4-03] age rule by birth month and year (London month)", () => {
  it("on 10 Dec 2026 someone born Dec 2008 passes and Jan 2009 fails", () => {
    expect(isAdultByMonth({ year: 2008, month: 12 }, DEC_2026)).toBe(true);
    expect(isAdultByMonth({ year: 2009, month: 1 }, DEC_2026)).toBe(false);
    expect(ageAnswer({ year: 2008, month: 12 }, DEC_2026)).toBe("adult");
    expect(ageAnswer({ year: 2009, month: 1 }, DEC_2026)).toBe("under_18");
  });

  it("works across the year boundary: in Jan 2027, Jan 2009 passes and Feb 2009 fails", () => {
    const jan = { year: 2027, month: 1 };
    expect(ageAnswer({ year: 2009, month: 1 }, jan)).toBe("adult");
    expect(ageAnswer({ year: 2009, month: 2 }, jan)).toBe("under_18");
    expect(ageAnswer({ year: 2008, month: 12 }, jan)).toBe("adult");
  });

  it("under 13 is told apart (born in this month 13 years ago is 13)", () => {
    expect(ageAnswer({ year: 2013, month: 12 }, DEC_2026)).toBe("under_18");
    expect(ageAnswer({ year: 2014, month: 1 }, DEC_2026)).toBe("under_13");
    expect(ageAnswer({ year: 2026, month: 12 }, DEC_2026)).toBe("under_13");
  });

  it("refuses a future month, over 120 years ago and out-of-range values as invalid", () => {
    expect(ageAnswer({ year: 2027, month: 1 }, DEC_2026)).toBe("invalid");
    expect(ageAnswer({ year: 2026, month: 13 }, DEC_2026)).toBe("invalid");
    expect(ageAnswer({ year: 1990, month: 0 }, DEC_2026)).toBe("invalid");
    expect(ageAnswer({ year: 1990, month: 1.5 }, DEC_2026)).toBe("invalid");
    expect(ageAnswer({ year: Number.NaN, month: 3 }, DEC_2026)).toBe("invalid");
    // 120 years ago this month is the oldest valid answer; the month before is too old.
    expect(ageAnswer({ year: 1906, month: 12 }, DEC_2026)).toBe("adult");
    expect(ageAnswer({ year: 1906, month: 11 }, DEC_2026)).toBe("invalid");
    expect(isAdultByMonth({ year: 1906, month: 11 }, DEC_2026)).toBe(false);
  });

  it("February and leap years make no difference (month granularity, no day)", () => {
    expect(ageAnswer({ year: 2008, month: 2 }, { year: 2026, month: 2 })).toBe("adult");
    expect(ageAnswer({ year: 2008, month: 3 }, { year: 2026, month: 2 })).toBe("under_18");
  });

  it("takes today's month in London, not UTC: 23:30 UTC on 31 Mar (BST) is already April", () => {
    expect(londonYearMonth(new Date("2027-03-31T23:30:00Z"))).toEqual({ year: 2027, month: 4 });
    expect(londonYearMonth(new Date("2026-12-31T23:30:00Z"))).toEqual({ year: 2026, month: 12 });
    expect(londonYearMonth(new Date("2027-01-01T00:00:00Z"))).toEqual({ year: 2027, month: 1 });
  });

  it("offers this year back to 120 years ago, newest first, with no default that passes", () => {
    const years = birthYearOptions(DEC_2026);
    expect(years[0]).toBe(2026);
    expect(years.at(-1)).toBe(2026 - AGE_MAX_YEARS);
    expect(years).toHaveLength(AGE_MAX_YEARS + 1);
    expect(monthName(1)).toBe("January");
    expect(monthName(12)).toBe("December");
  });
});
