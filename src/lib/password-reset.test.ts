import { describe, expect, it } from "vitest";
import { type PasswordLink, passwordLinkCheckFits, passwordLinkState } from "./password-reset";
import { STAFF_RESET_CHECKS } from "./staff-second-factor";

describe("[P5-14] Send password link: the check for each role", () => {
  it("an owner is rung, a staff member's owner confirms, an admin is met or reached as before", () => {
    const fits = (role: "admin" | "owner" | "staff") =>
      STAFF_RESET_CHECKS.filter((c) => passwordLinkCheckFits(role, c));
    expect(fits("owner")).toEqual(["rang_owner", "met_in_person", "known_contact"]);
    expect(fits("staff")).toEqual(["owner_confirmed", "met_in_person", "known_contact"]);
    expect(fits("admin")).toEqual(["met_in_person", "known_contact"]);
  });
});

describe("[P5-14] how an admin's password link stands", () => {
  const asked = new Date("2026-12-24T09:00:00Z");
  const at = (min: number, ms = 0) => new Date(asked.getTime() + min * 60_000 + ms);
  const link = (over: Partial<PasswordLink> = {}): PasswordLink => ({
    askedAt: asked,
    expiresAt: null,
    mailed: false,
    refused: false,
    used: false,
    ...over,
  });

  it("not mailed: on its way for five minutes, then not sent, though a token was made", () => {
    expect(passwordLinkState(link(), at(5))).toBe("sending");
    expect(passwordLinkState(link({ expiresAt: at(31) }), at(5, 1))).toBe("not_sent");
    expect(passwordLinkState(link({ refused: true }), at(1))).toBe("not_sent");
  });

  it("mailed: sent until its time is up; used counts above all", () => {
    const sent = link({ mailed: true, expiresAt: at(30) });
    expect(passwordLinkState(sent, at(30, -1))).toBe("sent");
    expect(passwordLinkState(sent, at(30))).toBe("expired");
    expect(passwordLinkState({ ...sent, used: true }, at(40))).toBe("used");
  });
});
