import { describe, expect, it } from "vitest";
import { parseFlagEvidence } from "./details";
import { flagSeverity } from "./severity";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sev = (rule: string, details: Record<string, unknown>) =>
  flagSeverity(parseFlagEvidence(rule, details));

describe("[P4-08] flag severity per rule", () => {
  it("[P4-08] award_over_shop_average: medium above 3×, high only above 10× (exact)", () => {
    const base = { shopId: ID(1), requestId: ID(2), windowAwards: 20, windowGold: 2_000 };
    expect(sev("award_over_shop_average", { ...base, gold: 1_000, ratio: 10 })).toBe("medium");
    expect(sev("award_over_shop_average", { ...base, gold: 1_001, ratio: 10 })).toBe("high");
    expect(sev("award_over_shop_average", { ...base, gold: 1, windowGold: 0 })).toBe("high");
  });

  it("[P4-08] staff_customer_weekly: medium up to 10 in the week, high from the 11th", () => {
    const base = {
      staffUserId: ID(4),
      userId: ID(3),
      shopId: ID(1),
      requestId: ID(2),
      weekStart: "2026-12-07",
      party: "approver",
    };
    expect(sev("staff_customer_weekly", { ...base, awards: 6 })).toBe("medium");
    expect(sev("staff_customer_weekly", { ...base, awards: 10 })).toBe("medium");
    expect(sev("staff_customer_weekly", { ...base, awards: 11 })).toBe("high");
  });

  it("[P4-08] award_same_device: high; medium when every shared key was seen only in-shop (S2)", () => {
    const base = {
      shopId: ID(1),
      requestId: ID(2),
      membershipId: ID(5),
      signal: "browser+ip",
      party: "approver",
      matches: 2,
    };
    expect(sev("award_same_device", { ...base, outsideShop: 1 })).toBe("high");
    expect(sev("award_same_device", { ...base, outsideShop: 0 })).toBe("medium");
    // P1-12's session-based flags (no in-shop split) stay high.
    expect(sev("award_same_device", { ...base, signal: "ip+ua" })).toBe("high");
  });

  it("[P4-08] device_many_accounts: low up to 7 accounts, medium from 8", () => {
    const base = { keyKind: "browser", ukMonth: "2026-12" };
    expect(sev("device_many_accounts", { ...base, accounts: 4 })).toBe("low");
    expect(sev("device_many_accounts", { ...base, accounts: 7 })).toBe("low");
    expect(sev("device_many_accounts", { ...base, accounts: 8 })).toBe("medium");
  });

  it("[P4-08] game_score_implausible: high for forged sessions; low for a fast child's small score (C6)", () => {
    const base = { userId: ID(3), ukDay: "2026-12-11", gameMs: 900, drops: 13 };
    for (const reason of ["unknown_session", "seed_mismatch", "replay"]) {
      expect(sev("game_score_implausible", { ...base, reason, score: 5 })).toBe("high");
    }
    for (const reason of ["too_fast", "burst"]) {
      expect(sev("game_score_implausible", { ...base, reason, score: 19 })).toBe("low");
      expect(sev("game_score_implausible", { ...base, reason, score: 20 })).toBe("medium");
    }
    for (const reason of ["malformed", "expired", "clock", "spawn_guard", "resubmitted"]) {
      expect(sev("game_score_implausible", { ...base, reason, score: 5 })).toBe("medium");
    }
  });

  it("[P4-08] request_far_from_shop: low up to 50 km, medium beyond", () => {
    const base = { shopId: ID(1), requestId: ID(2) };
    expect(sev("request_far_from_shop", { ...base, distanceKm: 3.1 })).toBe("low");
    expect(sev("request_far_from_shop", { ...base, distanceKm: 50 })).toBe("low");
    expect(sev("request_far_from_shop", { ...base, distanceKm: 50.1 })).toBe("medium");
  });

  it("[P4-08] fixed severities: team member and self-referral high; device cap low; the rest medium", () => {
    expect(
      sev("award_to_team_member", {
        shopId: ID(1),
        requestId: ID(2),
        membershipId: ID(5),
        teamRole: "staff",
      }),
    ).toBe("high");
    expect(sev("referral_self", { shopId: ID(1), membershipId: ID(5) })).toBe("high");
    expect(sev("device_signal_cap", { userId: ID(3), ukDay: "2026-12-11", rows: 50 })).toBe("low");
    expect(
      sev("customer_daily_awards", {
        userId: ID(3),
        shopId: ID(1),
        requestId: ID(2),
        ukDay: "2026-12-11",
        awards: 11,
      }),
    ).toBe("medium");
    expect(
      sev("game_score_pattern", {
        userId: ID(3),
        ukDay: "2026-12-11",
        sessionId: ID(6),
        perfects: 25,
        drops: 26,
        score: 25,
      }),
    ).toBe("medium");
    expect(sev("referral_unknown_code", { shopId: ID(1), membershipId: ID(5) })).toBe("medium");
    expect(sev("referral_other_shop", { shopId: ID(1), membershipId: ID(5) })).toBe("medium");
    expect(
      sev("referral_same_device", {
        shopId: ID(1),
        referralId: ID(7),
        signal: "ip+ua",
        matches: 1,
      }),
    ).toBe("medium");
    expect(
      sev("referral_award_reversed", { shopId: ID(1), referralId: ID(7), receiptId: ID(8) }),
    ).toBe("medium");
    expect(
      sev("referral_velocity", { userId: ID(3), shopId: ID(1), ukDay: "2026-12-11", qualified: 4 }),
    ).toBe("medium");
  });
});
