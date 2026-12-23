import { describe, expect, it } from "vitest";
import {
  resetLinkState,
  STAFF_RESET_CHECKS,
  staffResetCheckAllowed,
  staffResetCheckFits,
  staffResetTarget,
} from "./staff-second-factor";

describe("[P5-14] two-step reset: the identity check (rule 2)", () => {
  it("a lost, swapped or doubtful number leaves only the checks that don't ring it", () => {
    const left = (lost: boolean) =>
      STAFF_RESET_CHECKS.filter((c) => staffResetCheckAllowed(c, lost));
    expect(left(true)).toEqual(["met_in_person", "known_contact"]);
    expect(left(false)).toEqual([...STAFF_RESET_CHECKS]);
  });

  it("an owner is rung back themselves; a staff member is confirmed by their owner; never the other way round", () => {
    const left = (role: "owner" | "staff", lost: boolean) =>
      STAFF_RESET_CHECKS.filter((c) => staffResetCheckFits(role, c, lost));
    expect(left("owner", false)).toEqual(["rang_owner", "met_in_person", "known_contact"]);
    expect(left("staff", false)).toEqual(["owner_confirmed", "met_in_person", "known_contact"]);
    for (const role of ["owner", "staff"] as const) {
      expect(left(role, true)).toEqual(["met_in_person", "known_contact"]);
    }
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
  const at = (iso: string, mailed: boolean) =>
    resetLinkState({ mailed, createdAt, expiresAt }, new Date(iso));
  it.each([
    ["2026-12-23T10:00:30Z", false, "sending"],
    ["2026-12-23T10:05:00Z", false, "sending"],
    ["2026-12-23T10:05:01Z", false, "not_sent"],
    ["2026-12-25T10:00:00Z", false, "not_sent"],
    ["2026-12-23T10:00:30Z", true, "sent"],
    ["2026-12-24T09:59:59Z", true, "sent"],
    ["2026-12-24T10:00:00Z", true, "expired"],
  ] as const)("at %s, mailed %s: %s", (iso, mailed, state) => {
    expect(at(iso, mailed)).toBe(state);
  });
});
