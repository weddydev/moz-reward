import { describe, expect, it } from "vitest";
import { CODE_ALPHABET } from "./codes";
import {
  ATTRIBUTION_OUTCOMES,
  attributionFlag,
  generateReferralCode,
  isReferralBonus,
  normaliseReferralCode,
  REFERRAL_CODE_LENGTH,
  REFERRAL_CODE_PATTERN,
  REFERRAL_FLAG_RULES,
  referralBonus,
  referralCapWindow,
  referralLink,
  REFERRER_MONTHLY_CAP,
  referrerOutcome,
} from "./referrals";

const at = (iso: string): Date => new Date(iso);

describe("[P3-11] invite codes", () => {
  it("are 10 characters of the shop-code alphabet, random, and never repeat in a sample", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const code = generateReferralCode();
      expect(code).toHaveLength(REFERRAL_CODE_LENGTH);
      expect(new RegExp(REFERRAL_CODE_PATTERN).test(code)).toBe(true);
      for (const ch of code) expect(CODE_ALPHABET).toContain(ch);
      seen.add(code);
    }
    expect(seen.size).toBe(500);
    expect(REFERRAL_CODE_LENGTH).toBeGreaterThanOrEqual(8);
  });

  it("normalise a code from a link (case, spaces, dashes) and refuse anything that can't be one", () => {
    expect(normaliseReferralCode(" abcd-efgh 23 ")).toBe("ABCDEFGH23");
    expect(normaliseReferralCode("ABCDEFGH2")).toBeNull(); // 9 characters
    expect(normaliseReferralCode("ABCDEFGH234")).toBeNull(); // 11
    expect(normaliseReferralCode("ABCDEFGH0O")).toBeNull(); // 0 and O are never emitted
    expect(normaliseReferralCode("<script>12")).toBeNull();
    expect(normaliseReferralCode("A".repeat(65))).toBeNull();
  });

  it("build the shop's landing link carrying the code", () => {
    expect(referralLink("https://moz.example", "ABC234", "ABCDEFGH23")).toBe(
      "https://moz.example/s/ABC234?ref=ABCDEFGH23",
    );
  });
});

describe("[P3-11] abuse flags at join", () => {
  it("flag an unknown code, another shop's code and the member's own code; nothing else", () => {
    expect(attributionFlag("unknown")).toBe(REFERRAL_FLAG_RULES.unknown);
    expect(attributionFlag("other_shop")).toBe(REFERRAL_FLAG_RULES.other_shop);
    expect(attributionFlag("self")).toBe(REFERRAL_FLAG_RULES.self);
    const flagged = ATTRIBUTION_OUTCOMES.filter((o) => attributionFlag(o) !== null);
    expect(flagged.sort()).toEqual(["other_shop", "self", "unknown"]);
  });
});

describe("[P3-11] referrer cap (UK calendar month)", () => {
  it("pays the 10th bonus of a month and not the 11th; a left referrer gets nothing", () => {
    expect(REFERRER_MONTHLY_CAP).toBe(10);
    const base = { referrerActive: true, referrerIsApprover: false };
    expect(referrerOutcome({ ...base, paidThisMonth: 9 })).toBe("paid");
    expect(referrerOutcome({ ...base, paidThisMonth: 10 })).toBe("cap");
    expect(referrerOutcome({ ...base, referrerActive: false, paidThisMonth: 0 })).toBe("left");
    // A team member who referred the friend and approves their award: the self-award ban, not the cap.
    expect(referrerOutcome({ ...base, referrerIsApprover: true, paidThisMonth: 0 })).toBe(
      "approver",
    );
  });

  it("counts from 00:00 UK on the 1st to 00:00 UK on the next 1st, in GMT and BST", () => {
    // January (GMT): London midnight = UTC midnight.
    expect(referralCapWindow(at("2026-01-15T12:00:00Z"))).toEqual({
      from: at("2026-01-01T00:00:00Z"),
      to: at("2026-02-01T00:00:00Z"),
    });
    // July (BST): London midnight = 23:00 UTC the day before.
    expect(referralCapWindow(at("2026-07-10T09:00:00Z"))).toEqual({
      from: at("2026-06-30T23:00:00Z"),
      to: at("2026-07-31T23:00:00Z"),
    });
  });

  it("puts 23:59:59 UK on the last day in that month and 00:00:00 UK on the 1st in the next", () => {
    // 31 Oct 2026 23:59:59 GMT (clocks went back on 25 Oct).
    expect(referralCapWindow(at("2026-10-31T23:59:59Z")).from).toEqual(at("2026-09-30T23:00:00Z"));
    expect(referralCapWindow(at("2026-11-01T00:00:00Z")).from).toEqual(at("2026-11-01T00:00:00Z"));
    // 30 Apr 2026 23:59:59 BST = 22:59:59 UTC; 1 May 00:00 BST = 30 Apr 23:00 UTC.
    expect(referralCapWindow(at("2026-04-30T22:59:59Z")).from).toEqual(at("2026-03-31T23:00:00Z"));
    expect(referralCapWindow(at("2026-04-30T23:00:00Z")).from).toEqual(at("2026-04-30T23:00:00Z"));
  });

  it("spans the clock-change days: March (23 h day) and October (25 h day) are whole months", () => {
    const march = referralCapWindow(at("2026-03-29T12:00:00Z")); // spring forward 29 Mar
    expect(march).toEqual({ from: at("2026-03-01T00:00:00Z"), to: at("2026-03-31T23:00:00Z") });
    expect(march.to.getTime() - march.from.getTime()).toBe((31 * 24 - 1) * 3_600_000);
    const october = referralCapWindow(at("2026-10-25T12:00:00Z")); // fall back 25 Oct
    expect(october).toEqual({ from: at("2026-09-30T23:00:00Z"), to: at("2026-11-01T00:00:00Z") });
    expect(october.to.getTime() - october.from.getTime()).toBe((31 * 24 + 1) * 3_600_000);
  });
});

describe("[P3-11] bonus at the qualifying approval", () => {
  it("uses the setting in force then: off lapses, on pays both, the cap and leaving cost only the referrer", () => {
    expect(referralBonus(null, "paid")).toEqual({ status: "lapsed" });
    expect(referralBonus(25, "paid")).toEqual({
      status: "rewarded",
      refereeGold: 25,
      referrerGold: 25,
    });
    expect(referralBonus(25, "cap")).toEqual({
      status: "rewarded",
      refereeGold: 25,
      referrerGold: 0,
    });
    for (const outcome of ["left", "approver"] as const) {
      expect(referralBonus(25, outcome)).toEqual({
        status: "rewarded",
        refereeGold: 25,
        referrerGold: 0,
      });
    }
  });

  it("accepts a bonus of 1 to 1000 whole gold only", () => {
    expect(isReferralBonus(1)).toBe(true);
    expect(isReferralBonus(1000)).toBe(true);
    expect(isReferralBonus(0)).toBe(false);
    expect(isReferralBonus(1001)).toBe(false);
    expect(isReferralBonus(2.5)).toBe(false);
    expect(referralBonus(0, "paid")).toEqual({ status: "lapsed" });
  });
});
