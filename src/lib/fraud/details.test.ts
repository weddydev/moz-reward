import { describe, expect, it } from "vitest";
import { FraudDetailsError, FLAG_DETAIL_RULES, parseFlagEvidence } from "./details";
import { FRAUD_RULES } from "./rules";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** One valid details object per rule (the shape each rule's job writes). */
const VALID: Record<string, Record<string, unknown>> = {
  award_over_shop_average: {
    shopId: ID(1),
    requestId: ID(2),
    gold: 1_200,
    windowAwards: 20,
    windowGold: 3_000,
    ratio: 8,
  },
  customer_daily_awards: {
    userId: ID(3),
    shopId: ID(1),
    requestId: ID(2),
    ukDay: "2026-12-11",
    awards: 11,
  },
  staff_customer_weekly: {
    staffUserId: ID(4),
    userId: ID(3),
    shopId: ID(1),
    requestId: ID(2),
    weekStart: "2026-12-07",
    awards: 6,
    party: "approver",
  },
  award_same_device: {
    shopId: ID(1),
    requestId: ID(2),
    membershipId: ID(5),
    signal: "ip+ua",
    party: "approver+router",
    matches: 2,
  },
  award_to_team_member: { shopId: ID(1), requestId: ID(2), membershipId: ID(5), teamRole: "owner" },
  device_many_accounts: { keyKind: "browser", accounts: 4, ukMonth: "2026-12" },
  device_signal_cap: { userId: ID(3), ukDay: "2026-12-11", rows: 50 },
  game_score_implausible: {
    userId: ID(3),
    ukDay: "2026-12-11",
    reason: "too_fast",
    score: 12,
    gameMs: 900,
    drops: 13,
    sessionId: ID(6),
  },
  game_score_pattern: {
    userId: ID(3),
    ukDay: "2026-12-11",
    sessionId: ID(6),
    perfects: 25,
    drops: 26,
    score: 25,
  },
  referral_unknown_code: { shopId: ID(1), membershipId: ID(5) },
  referral_other_shop: { shopId: ID(1), membershipId: ID(5) },
  referral_self: { shopId: ID(1), membershipId: ID(5) },
  referral_same_device: { shopId: ID(1), referralId: ID(7), signal: "ip+ua", matches: 1 },
  referral_award_reversed: { shopId: ID(1), referralId: ID(7), receiptId: ID(8) },
  referral_velocity: { userId: ID(3), shopId: ID(1), ukDay: "2026-12-11", qualified: 4 },
  request_far_from_shop: { shopId: ID(1), requestId: ID(2), distanceKm: 12.3 },
};

describe("[P4-08] flag details allow-list: ids and numbers only", () => {
  it("[P4-08] covers every rule, and each rule's job shape passes", () => {
    expect([...FLAG_DETAIL_RULES].sort()).toEqual(Object.values(FRAUD_RULES).sort());
    for (const rule of FLAG_DETAIL_RULES) {
      expect(parseFlagEvidence(rule, VALID[rule])).toEqual({ rule, details: VALID[rule] });
    }
  });

  it("[P4-08] the details P4-07 and P3-11 already write still pass (no session id; legacy device signal)", () => {
    const { sessionId: _s, ...noSession } = VALID.game_score_implausible as Record<string, unknown>;
    expect(parseFlagEvidence("game_score_implausible", noSession).rule).toBe(
      "game_score_implausible",
    );
    for (const reason of ["unknown_session", "resubmitted", "seed_mismatch", "replay"]) {
      expect(() =>
        parseFlagEvidence("game_score_implausible", { ...VALID.game_score_implausible, reason }),
      ).not.toThrow();
    }
    expect(() =>
      parseFlagEvidence("award_same_device", { ...VALID.award_same_device, outsideShop: 0 }),
    ).not.toThrow();
  });

  it("[P4-08] refuses a name, an email, a phone number, a coordinate and a hash", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["award_to_team_member", { ...VALID.award_to_team_member, name: "Jane Smith" }],
      ["award_same_device", { ...VALID.award_same_device, signal: "jane@example.com" }],
      ["award_same_device", { ...VALID.award_same_device, party: "07700 900123" }],
      ["customer_daily_awards", { ...VALID.customer_daily_awards, phone: 7_700_900_123 }],
      ["request_far_from_shop", { ...VALID.request_far_from_shop, distanceKm: 51.5074 }],
      ["request_far_from_shop", { ...VALID.request_far_from_shop, lat: 51.5, lng: -0.1 }],
      ["device_many_accounts", { ...VALID.device_many_accounts, keyKind: "a".repeat(64) }],
      ["device_many_accounts", { ...VALID.device_many_accounts, ipHash: "ab".repeat(32) }],
      ["referral_self", { ...VALID.referral_self, shopId: "Corner Café" }],
      ["award_over_shop_average", { ...VALID.award_over_shop_average, gold: 12.5 }],
      ["award_over_shop_average", { ...VALID.award_over_shop_average, gold: -1 }],
      ["game_score_pattern", { ...VALID.game_score_pattern, meta: { ip: "203.0.113.9" } }],
      ["device_signal_cap", { ...VALID.device_signal_cap, ukDay: "11 Dec 2026" }],
    ];
    for (const [rule, details] of cases) {
      expect(() => parseFlagEvidence(rule, details), `${rule} ${JSON.stringify(details)}`).toThrow(
        FraudDetailsError,
      );
    }
  });

  it("[P4-08] refuses an unknown rule, a missing key and a non-object", () => {
    expect(() => parseFlagEvidence("made_up_rule", {})).toThrow(FraudDetailsError);
    const { requestId: _r, ...missing } = VALID.request_far_from_shop as Record<string, unknown>;
    expect(() => parseFlagEvidence("request_far_from_shop", missing)).toThrow(FraudDetailsError);
    expect(() => parseFlagEvidence("referral_self", null)).toThrow(FraudDetailsError);
    expect(() => parseFlagEvidence("referral_self", [ID(1)])).toThrow(FraudDetailsError);
  });

  it("[P4-08] the error names the rule and the keys, never the refused values", () => {
    try {
      parseFlagEvidence("award_same_device", {
        ...VALID.award_same_device,
        signal: "jane@example.com",
        email: "jane@example.com",
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(FraudDetailsError);
      const msg = (e as Error).message;
      expect(msg).toContain("award_same_device");
      expect(msg).toContain("signal");
      expect(msg).not.toContain("jane@example.com");
      expect(msg).not.toContain("example");
    }
  });
});
