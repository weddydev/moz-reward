import { describe, expect, it } from "vitest";
import { playerDayId, ukDayKey, ukMonthKey, ukWeekKey, windowEntityId } from "./entity";

const USER = "0E2F5B1C-0000-4000-8000-000000000001";
const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("[P4-08] windowEntityId: one flag per rule and window", () => {
  it("[P4-08] playerDayId keeps P4-07's value (open game flags dedupe across the move)", () => {
    // Computed with P4-07's `playerDayId` in src/server/jobs/game-flag.ts before it moved here.
    expect(playerDayId(USER, "2026-12-10")).toBe("41b9294d-e33e-8430-b5cc-49cd0f21e2fd");
    expect(playerDayId(USER.toLowerCase(), "2026-12-10")).toBe(playerDayId(USER, "2026-12-10"));
    expect(windowEntityId("game_player_day", [USER, "2026-12-10"])).toBe(
      playerDayId(USER, "2026-12-10"),
    );
  });

  it("[P4-08] a name-based version 8 UUID, stable, different per kind, part and window", () => {
    const a = windowEntityId("customer_day", [USER, "2026-12-10"]);
    expect(a).toMatch(UUID_V8);
    expect(windowEntityId("customer_day", [USER, "2026-12-10"])).toBe(a);
    expect(windowEntityId("customer_day", [USER, "2026-12-11"])).not.toBe(a);
    expect(windowEntityId("user_day", [USER, "2026-12-10"])).not.toBe(a);
    expect(windowEntityId("referrer_day", [USER, "2026-12-10"])).not.toBe(a);
  });

  it("[P4-08] parts are canonical: case-insensitive, and no part may hide a separator", () => {
    expect(windowEntityId("device_month", ["browser", "Safari", "ab12", "2026-12"])).toBe(
      windowEntityId("device_month", ["browser", "safari", "AB12", "2026-12"]),
    );
    expect(() => windowEntityId("customer_day", [`${USER}:x`, "2026-12-10"])).toThrow(RangeError);
    expect(() => windowEntityId("customer_day", ["", "2026-12-10"])).toThrow(RangeError);
    expect(() => windowEntityId("customer_day", [])).toThrow(RangeError);
  });
});

describe("[P4-08] UK day, ISO week and month keys across the clock changes", () => {
  it("[P4-08] spring forward (Sun 29 Mar 2026): 23:59:59 and 00:00:00 London on each side", () => {
    // Sat 28 Mar 23:59:59 GMT = 23:59:59Z; Sun 29 Mar 00:00:00 GMT = 00:00:00Z.
    expect(ukDayKey(new Date("2026-03-28T23:59:59Z"))).toBe("2026-03-28");
    expect(ukDayKey(new Date("2026-03-29T00:00:00Z"))).toBe("2026-03-29");
    // Sun 29 Mar 23:59:59 BST = 22:59:59Z (still week of Mon 23 Mar); Mon 30 Mar 00:00:00 BST = 23:00:00Z.
    expect(ukDayKey(new Date("2026-03-29T22:59:59Z"))).toBe("2026-03-29");
    expect(ukWeekKey(new Date("2026-03-29T22:59:59Z"))).toBe("2026-03-23");
    expect(ukDayKey(new Date("2026-03-29T23:00:00Z"))).toBe("2026-03-30");
    expect(ukWeekKey(new Date("2026-03-29T23:00:00Z"))).toBe("2026-03-30");
  });

  it("[P4-08] fall back (Sun 25 Oct 2026): 23:59:59 and 00:00:00 London on each side", () => {
    // Sat 24 Oct 23:59:59 BST = 22:59:59Z; Sun 25 Oct 00:00:00 BST = 23:00:00Z on the 24th.
    expect(ukDayKey(new Date("2026-10-24T22:59:59Z"))).toBe("2026-10-24");
    expect(ukDayKey(new Date("2026-10-24T23:00:00Z"))).toBe("2026-10-25");
    // Sun 25 Oct 23:59:59 GMT = 23:59:59Z (week of Mon 19 Oct); Mon 26 Oct 00:00:00 GMT = 00:00:00Z.
    expect(ukDayKey(new Date("2026-10-25T23:59:59Z"))).toBe("2026-10-25");
    expect(ukWeekKey(new Date("2026-10-25T23:59:59Z"))).toBe("2026-10-19");
    expect(ukDayKey(new Date("2026-10-26T00:00:00Z"))).toBe("2026-10-26");
    expect(ukWeekKey(new Date("2026-10-26T00:00:00Z"))).toBe("2026-10-26");
  });

  it("[P4-08] the UK month turns at London midnight, not UTC", () => {
    expect(ukMonthKey(new Date("2026-10-31T23:59:59Z"))).toBe("2026-10");
    expect(ukMonthKey(new Date("2026-11-01T00:00:00Z"))).toBe("2026-11");
    // 1 Apr 00:00 BST = 31 Mar 23:00Z.
    expect(ukMonthKey(new Date("2026-03-31T22:59:59Z"))).toBe("2026-03");
    expect(ukMonthKey(new Date("2026-03-31T23:00:00Z"))).toBe("2026-04");
  });
});
