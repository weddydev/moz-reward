import { describe, expect, it } from "vitest";
import {
  resetLinkState,
  STAFF_RESET_CHECKS,
  staffResetCheckAllowed,
  staffResetTarget,
} from "./staff-second-factor";

describe("[P5-14] two-step reset: the identity check (rule 2)", () => {
  it("a lost, swapped or doubtful number leaves only the checks that don't ring it", () => {
    const left = (lost: boolean) =>
      STAFF_RESET_CHECKS.filter((c) => staffResetCheckAllowed(c, lost));
    expect(left(true)).toEqual(["met_in_person", "known_contact"]);
    expect(left(false)).toEqual([...STAFF_RESET_CHECKS]);
  });

  it("the step-up target names both the shop and the person", () => {
    const keys = [
      staffResetTarget("s1", "u1"),
      staffResetTarget("s2", "u1"),
      staffResetTarget("s1", "u2"),
    ];
    expect(new Set(keys).size).toBe(3);
  });
});

describe("[P5-14] two-step reset: how the emailed link stands", () => {
  const createdAt = new Date("2026-12-23T10:00:00Z");
  const expiresAt = new Date("2026-12-24T10:00:00Z");
  const at = (iso: string, sendCount: number) =>
    resetLinkState({ sendCount, createdAt, expiresAt }, new Date(iso));
  it.each([
    ["2026-12-23T10:00:30Z", 1, "sending"],
    ["2026-12-23T10:05:00Z", 1, "sending"],
    ["2026-12-23T10:05:01Z", 1, "not_sent"],
    ["2026-12-25T10:00:00Z", 1, "not_sent"],
    ["2026-12-23T10:00:30Z", 2, "sent"],
    ["2026-12-24T09:59:59Z", 2, "sent"],
    ["2026-12-24T10:00:00Z", 2, "expired"],
  ] as const)("at %s with send_count %i: %s", (iso, sends, state) => {
    expect(at(iso, sends)).toBe(state);
  });
});
