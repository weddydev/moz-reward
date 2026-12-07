import { describe, expect, it } from "vitest";
import { type ConsentFacts, mayNotify } from "./notification-consent";

const base: ConsentFacts = {
  kind: "marketing",
  channel: "push",
  recipient: "member",
  optedIn: true,
  muted: false,
  left: false,
  erased: false,
  blocked: false,
  categoryOn: true,
  planAllowsMarketing: true,
  teamSettingOn: true,
};

/** Every combination of the matrix's dimensions (MUST 9: class × opt-in × mute × category × plan × left × erased × blocked). */
function* matrix(): Generator<ConsentFacts> {
  for (const kind of ["marketing", "transactional"] as const)
    for (const channel of ["inbox", "push"] as const)
      for (const recipient of ["member", "team"] as const)
        for (const optedIn of [true, false, null])
          for (const muted of [false, true])
            for (const categoryOn of [true, false])
              for (const planAllowsMarketing of [true, false])
                for (const left of [false, true])
                  for (const erased of [false, true])
                    for (const blocked of [false, true])
                      for (const teamSettingOn of [true, false])
                        yield {
                          kind,
                          channel,
                          recipient,
                          optedIn,
                          muted,
                          categoryOn,
                          planAllowsMarketing,
                          left,
                          erased,
                          blocked,
                          teamSettingOn,
                        };
}

describe("[P3-07] the one consent rule (security design MUST 9)", () => {
  it("marketing reaches only an opted-in, unmuted, current member with the category on at a shop whose plan allows it", () => {
    for (const f of matrix()) {
      if (f.kind !== "marketing") continue;
      const expected =
        f.recipient === "member" &&
        f.optedIn === true &&
        !f.muted &&
        f.categoryOn &&
        f.planAllowsMarketing &&
        !f.left &&
        !f.erased &&
        !f.blocked;
      expect(mayNotify(f), JSON.stringify(f)).toBe(expected);
    }
  });

  it("the inbox and push answer the same for marketing (category off → no inbox item either)", () => {
    for (const f of matrix())
      if (f.kind === "marketing")
        expect(mayNotify({ ...f, channel: "inbox" })).toBe(mayNotify({ ...f, channel: "push" }));
    expect(mayNotify({ ...base, channel: "inbox", categoryOn: false })).toBe(false);
  });

  it("transactional ignores opt-in, categories and plan; push respects mute (customers) or the shop setting (teams)", () => {
    for (const f of matrix()) {
      if (f.kind !== "transactional") continue;
      const expected = f.erased
        ? false
        : f.channel === "inbox"
          ? true
          : f.recipient === "team"
            ? f.teamSettingOn
            : !f.muted;
      expect(mayNotify(f), JSON.stringify(f)).toBe(expected);
    }
  });

  it("named cases from the brief", () => {
    const tx = { ...base, kind: "transactional" as const };
    // An opted-out member still gets a transactional push…
    expect(mayNotify({ ...tx, optedIn: false })).toBe(true);
    // …but not for a muted shop: inbox only.
    expect(mayNotify({ ...tx, muted: true })).toBe(false);
    expect(mayNotify({ ...tx, muted: true, channel: "inbox" })).toBe(true);
    // C-140: restricted/suspended/closed refuse marketing, transactional still goes.
    expect(mayNotify({ ...base, planAllowsMarketing: false })).toBe(false);
    expect(mayNotify({ ...tx, planAllowsMarketing: false })).toBe(true);
    // C-126: a team setting off → no push, the inbox row stays.
    const team = { ...tx, recipient: "team" as const, teamSettingOn: false };
    expect(mayNotify(team)).toBe(false);
    expect(mayNotify({ ...team, channel: "inbox" })).toBe(true);
    // Not asked yet is not consent.
    expect(mayNotify({ ...base, optedIn: null })).toBe(false);
    // Erased: nothing, on any channel.
    expect(mayNotify({ ...tx, erased: true, channel: "inbox" })).toBe(false);
    // Blocked by an admin (P3-14, P3-D close security L6): no marketing; transactional notices still go.
    expect(mayNotify({ ...base, blocked: true })).toBe(false);
    expect(mayNotify({ ...tx, blocked: true })).toBe(true);
  });
});
