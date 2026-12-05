import { describe, expect, it } from "vitest";
import {
  acceptsOffers,
  birthdayExpiresAt,
  birthdayInYear,
  birthdayMatches,
  DEFAULT_TEMPLATES,
  draftFor,
  isWinbackThreshold,
  type SuggestionMember,
  sendCheck,
  winbackBlocked,
  winbackCycle,
  winbackDue,
  winbackDueBefore,
  winbackRepeatFrom,
} from "./suggestions";

const at = (iso: string): Date => new Date(iso);
const member = (over: Partial<SuggestionMember> = {}): SuggestionMember => ({
  leftAt: null,
  marketingOptIn: true,
  muted: false,
  erased: false,
  lastVisitAt: at("2026-09-01T12:00:00Z"),
  joinedAt: at("2026-01-01T12:00:00Z"),
  ...over,
});

describe("[P3-10] birthday cycle", () => {
  it("keeps 29 Feb on 28 Feb in a year without one, and on 29 Feb in a leap year", () => {
    expect(birthdayInYear(29, 2, 2027)).toBe("2027-02-28");
    expect(birthdayInYear(29, 2, 2028)).toBe("2028-02-29");
    expect(birthdayInYear(5, 12, 2026)).toBe("2026-12-05");
  });

  it("a run looks 1 to 7 London days ahead, never today or 8 days on", () => {
    const m = birthdayMatches(at("2026-12-05T06:00:00Z"));
    expect(m.map((x) => x.cycle)).toEqual([
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    expect(m).toContainEqual({ cycle: "2026-12-12", day: 12, month: 12 });
    expect(m.some((x) => x.cycle === "2026-12-05" || x.cycle === "2026-12-13")).toBe(false);
  });

  it("crosses the year end", () => {
    const m = birthdayMatches(at("2026-12-28T06:00:00Z"));
    expect(m.at(-1)).toEqual({ cycle: "2027-01-04", day: 4, month: 1 });
    expect(m).toContainEqual({ cycle: "2027-01-01", day: 1, month: 1 });
  });

  it("28 Feb in a non-leap year also takes 29 Feb birthdays; a leap year keeps them on the 29th", () => {
    const plain = birthdayMatches(at("2027-02-21T06:00:00Z"));
    expect(plain.filter((x) => x.cycle === "2027-02-28")).toEqual([
      { cycle: "2027-02-28", day: 28, month: 2 },
      { cycle: "2027-02-28", day: 29, month: 2 },
    ]);
    const leap = birthdayMatches(at("2028-02-22T06:00:00Z"));
    expect(leap).toContainEqual({ cycle: "2028-02-29", day: 29, month: 2 });
    expect(leap.filter((x) => x.cycle === "2028-02-28")).toEqual([
      { cycle: "2028-02-28", day: 28, month: 2 },
    ]);
  });

  it("reads the London date: 23:59:59 and 00:00:00 UK fall on different days (BST)", () => {
    // 23:59:59 BST on 1 Jul is 22:59:59 UTC; 00:00:00 BST on 2 Jul is 23:00:00 UTC on 1 Jul.
    expect(birthdayMatches(at("2026-07-01T22:59:59Z"))[0]?.cycle).toBe("2026-07-02");
    expect(birthdayMatches(at("2026-07-01T23:00:00Z"))[0]?.cycle).toBe("2026-07-03");
  });

  it("is the same 7 days on both clock-change days (06:00 UK)", () => {
    // 29 Mar 2026: clocks go forward (23 h day); 25 Oct 2026: back (25 h day). 06:00 UK = 05:00 / 06:00 UTC.
    const spring = birthdayMatches(at("2026-03-29T05:00:00Z"));
    expect([spring[0]?.cycle, spring.at(-1)?.cycle]).toEqual(["2026-03-30", "2026-04-05"]);
    const autumn = birthdayMatches(at("2026-10-25T06:00:00Z"));
    expect([autumn[0]?.cycle, autumn.at(-1)?.cycle]).toEqual(["2026-10-26", "2026-11-01"]);
  });

  it("a birthday draft expires at 00:00 UK the day after the birthday, across a clock change", () => {
    expect(birthdayExpiresAt("2026-12-12").toISOString()).toBe("2026-12-13T00:00:00.000Z");
    expect(birthdayExpiresAt("2026-07-12").toISOString()).toBe("2026-07-12T23:00:00.000Z");
    // The birthday is the 23 h day; the next day starts at 00:00 BST.
    expect(birthdayExpiresAt("2026-03-29").toISOString()).toBe("2026-03-29T23:00:00.000Z");
    // The birthday is the 25 h day; the next day starts at 00:00 GMT.
    expect(birthdayExpiresAt("2026-10-25").toISOString()).toBe("2026-10-26T00:00:00.000Z");
  });
});

describe("[P3-10] win-back", () => {
  it("the cycle is the London date of the last visit, or of the join before any visit", () => {
    expect(winbackCycle(at("2026-07-01T23:30:00Z"), at("2026-01-01T00:00:00Z"))).toBe("2026-07-02");
    expect(winbackCycle(null, at("2026-01-01T09:00:00Z"))).toBe("2026-01-01");
  });

  it("is due at the threshold in London days (30/60/90), not a day before", () => {
    const now = at("2026-12-05T06:30:00Z");
    expect(winbackDue(at("2026-11-05T20:00:00Z"), now, 30)).toBe(true);
    expect(winbackDue(at("2026-11-06T09:00:00Z"), now, 30)).toBe(false);
    expect(winbackDue(at("2026-10-06T10:00:00Z"), now, 60)).toBe(true);
    expect(winbackDue(at("2026-10-07T00:30:00Z"), now, 60)).toBe(false);
    expect(winbackDue(at("2026-09-06T10:00:00Z"), now, 90)).toBe(true);
  });

  it("the job's instant agrees with the day rule, on a clock-change day too", () => {
    for (const now of [
      at("2026-12-05T06:30:00Z"),
      at("2026-03-29T05:30:00Z"),
      at("2026-10-25T06:30:00Z"),
    ]) {
      for (const t of [30, 60, 90] as const) {
        const edge = winbackDueBefore(now, t);
        expect(winbackDue(new Date(edge.getTime() - 1), now, t)).toBe(true);
        expect(winbackDue(edge, now, t)).toBe(false);
      }
    }
  });

  it("a win-back sent or skipped in the last 60 London days blocks a new one; day 60 doesn't", () => {
    const now = at("2026-12-05T06:30:00Z");
    expect(winbackBlocked(null, now)).toBe(false);
    expect(winbackBlocked(at("2026-10-07T10:00:00Z"), now)).toBe(true); // 59 days
    expect(winbackBlocked(at("2026-10-06T10:00:00Z"), now)).toBe(false); // 60 days
    const from = winbackRepeatFrom(now);
    expect(winbackBlocked(from, now)).toBe(true);
    expect(winbackBlocked(new Date(from.getTime() - 1), now)).toBe(false);
  });

  it("thresholds are 30, 60 or 90 only", () => {
    expect([30, 60, 90].every(isWinbackThreshold)).toBe(true);
    expect([0, 45, 120].some(isWinbackThreshold)).toBe(false);
  });
});

describe("[P3-10] eligibility and the send-time check", () => {
  const now = at("2026-12-05T10:00:00Z");
  const birthday = {
    kind: "birthday" as const,
    cycle: "2026-12-08",
    expiresAt: at("2026-12-09T00:00:00Z"),
  };
  const winback = { kind: "winback" as const, cycle: "2026-09-01", expiresAt: null };

  it("only current, opted-in, unmuted, not erased members accept offers", () => {
    expect(acceptsOffers(member())).toBe(true);
    expect(acceptsOffers(member({ marketingOptIn: null }))).toBe(false);
    expect(acceptsOffers(member({ marketingOptIn: false }))).toBe(false);
    expect(acceptsOffers(member({ muted: true }))).toBe(false);
    expect(acceptsOffers(member({ leftAt: now }))).toBe(false);
    expect(acceptsOffers(member({ erased: true }))).toBe(false);
  });

  it("sends to a member who still accepts offers", () => {
    expect(sendCheck(birthday, member(), now)).toBe("send");
    expect(sendCheck(winback, member(), now)).toBe("send");
  });

  it("opted out or muted after the draft was made: not sent", () => {
    expect(sendCheck(birthday, member({ marketingOptIn: false }), now)).toBe("not_sent");
    expect(sendCheck(winback, member({ muted: true }), now)).toBe("not_sent");
  });

  it("left or erased: withdrawn", () => {
    expect(sendCheck(birthday, member({ leftAt: now }), now)).toBe("withdrawn");
    expect(sendCheck(winback, member({ erased: true }), now)).toBe("withdrawn");
  });

  it("a win-back is withdrawn once the member has visited since; a birthday isn't", () => {
    const visited = member({ lastVisitAt: at("2026-12-01T12:00:00Z") });
    expect(sendCheck(winback, visited, now)).toBe("withdrawn");
    expect(sendCheck(birthday, visited, now)).toBe("send");
  });

  it("a birthday draft expires after the birthday (00:00 UK the day after)", () => {
    expect(sendCheck(birthday, member(), at("2026-12-08T23:59:59Z"))).toBe("send");
    expect(sendCheck(birthday, member(), at("2026-12-09T00:00:00Z"))).toBe("expired");
  });
});

describe("[P3-10] templates", () => {
  it("a new draft copies the saved template, else the default", () => {
    const saved = {
      title: "Cake on us",
      description: "A slice for your birthday.",
      terms: null,
      validDays: 7,
    };
    expect(draftFor("birthday", saved)).toBe(saved);
    expect(draftFor("winback", null)).toBe(DEFAULT_TEMPLATES.winback);
  });

  it("the defaults fit the private offer limits", () => {
    for (const t of Object.values(DEFAULT_TEMPLATES)) {
      expect(t.title.length).toBeLessThanOrEqual(60);
      expect(t.description.length).toBeLessThanOrEqual(300);
      expect(t.validDays).toBeGreaterThanOrEqual(1);
      expect(t.validDays).toBeLessThanOrEqual(30);
    }
  });
});
