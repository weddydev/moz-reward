import { describe, expect, it } from "vitest";
import { msSinceUkMidnight, msToClearOfUkMidnight, todayAgo } from "./uk-clock";

const MIN = 60_000;
const at = (iso: string) => new Date(iso).getTime();

describe("[P4-07] UK clock helpers for day-bound integration tests (KI-349)", () => {
  it("[P4-07] counts from UK midnight in winter (GMT) and summer (BST)", () => {
    expect(msSinceUkMidnight(at("2026-12-11T00:03:00.250Z"))).toBe(3 * MIN + 250);
    // 00:10 BST is 23:10 UTC the day before.
    expect(msSinceUkMidnight(at("2026-07-14T23:10:00Z"))).toBe(10 * MIN);
  });

  it("[P4-07] todayAgo keeps a row on the current UK day: the full age by day, less just after midnight", () => {
    expect(todayAgo(10 * MIN, at("2026-12-11T09:00:00Z"))).toBe(10 * MIN);
    expect(todayAgo(10 * MIN, at("2026-12-11T00:03:00Z"))).toBe(3 * MIN - 5_000);
    expect(todayAgo(10 * MIN, at("2026-12-11T00:00:02Z"))).toBe(0);
  });

  it("[P4-07] waits only within the margin either side of UK midnight", () => {
    expect(msToClearOfUkMidnight(MIN, at("2026-12-11T09:00:00Z"))).toBe(0);
    expect(msToClearOfUkMidnight(MIN, at("2026-12-11T00:00:20Z"))).toBe(40_000);
    expect(msToClearOfUkMidnight(MIN, at("2026-12-10T23:59:30Z"))).toBe(90_000);
    expect(msToClearOfUkMidnight(MIN, at("2026-12-11T00:01:00Z"))).toBe(0);
  });
});
