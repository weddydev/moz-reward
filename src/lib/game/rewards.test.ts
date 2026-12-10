import { describe, expect, it } from "vitest";
import {
  GAME_PLATFORM_DEFAULTS,
  GAME_REWARD_SUGGESTED,
  gamePlatformSettingsSchema,
  gameRewardSettingsSchema,
  payableBonus,
  rewardSnapshot,
  startEligibility,
} from "./rewards";

const platform = GAME_PLATFORM_DEFAULTS;

describe("[P4-07] game reward settings and daily rules", () => {
  it("[P4-07] platform defaults: 10 plays, bonus ≤ 50, threshold 5–200; suggested 20 for +10 (small)", () => {
    expect(platform).toEqual({
      eligiblePlaysPerDay: 10,
      bonusMaxGold: 50,
      thresholdMin: 5,
      thresholdMax: 200,
    });
    expect(gamePlatformSettingsSchema.parse(platform)).toEqual(platform);
    expect(GAME_REWARD_SUGGESTED).toEqual({ threshold: 20, bonusGold: 10 });
    // "Small" (DECISIONS): at most 5% of the default 1,000-gold ingot.
    expect(platform.bonusMaxGold).toBeLessThanOrEqual(50);
  });

  it("[P4-07] platform bounds: plays 1–10, bonus max 1–100, threshold 1 ≤ min ≤ max ≤ 1000", () => {
    const p = (patch: Partial<typeof platform>) =>
      gamePlatformSettingsSchema.safeParse({ ...platform, ...patch }).success;
    expect(p({ eligiblePlaysPerDay: 1 })).toBe(true);
    expect(p({ eligiblePlaysPerDay: 0 })).toBe(false);
    expect(p({ eligiblePlaysPerDay: 11 })).toBe(false);
    expect(p({ bonusMaxGold: 100 })).toBe(true);
    expect(p({ bonusMaxGold: 101 })).toBe(false);
    expect(p({ bonusMaxGold: 0 })).toBe(false);
    expect(p({ thresholdMin: 1, thresholdMax: 1_000 })).toBe(true);
    expect(p({ thresholdMin: 0 })).toBe(false);
    expect(p({ thresholdMax: 1_001 })).toBe(false);
    expect(p({ thresholdMin: 50, thresholdMax: 50 })).toBe(true);
    expect(p({ thresholdMin: 51, thresholdMax: 50 })).toBe(false);
    expect(p({ bonusMaxGold: 2.5 })).toBe(false);
  });

  it("[P4-07] shop settings: enabling needs threshold and bonus inside the platform bounds", () => {
    const schema = gameRewardSettingsSchema(platform);
    const s = (v: object) =>
      schema.safeParse({ enabled: true, threshold: 20, bonusGold: 10, ...v });
    expect(s({}).success).toBe(true);
    expect(s({ threshold: 5 }).success).toBe(true);
    expect(s({ threshold: 4 }).success).toBe(false);
    expect(s({ threshold: 200 }).success).toBe(true);
    expect(s({ threshold: 201 }).success).toBe(false);
    expect(s({ bonusGold: 50 }).success).toBe(true);
    expect(s({ bonusGold: 51 }).success).toBe(false);
    expect(s({ bonusGold: 0 }).success).toBe(false);
    expect(s({ threshold: 20.5 }).success).toBe(false);
    // Off: only the static bounds the database checks (1–1000, 1–100), so a saved draft survives a tighter platform.
    expect(s({ enabled: false, threshold: 500, bonusGold: 80 }).success).toBe(true);
    expect(s({ enabled: false, threshold: 1_001 }).success).toBe(false);
    expect(s({ enabled: false, bonusGold: 101 }).success).toBe(false);
  });

  it("[P4-07] snapshot at start: the shop's values clamped to the platform row", () => {
    expect(rewardSnapshot({ threshold: 20, bonusGold: 10 }, platform)).toEqual({
      threshold: 20,
      bonusGold: 10,
    });
    expect(rewardSnapshot({ threshold: 2, bonusGold: 90 }, platform)).toEqual({
      threshold: 5,
      bonusGold: 50,
    });
    expect(rewardSnapshot({ threshold: 900, bonusGold: 1 }, platform)).toEqual({
      threshold: 200,
      bonusGold: 1,
    });
  });

  it("[P4-07] pay: the snapshot, never more than today's platform maximum", () => {
    expect(payableBonus(10, 50)).toBe(10);
    expect(payableBonus(40, 25)).toBe(25);
    expect(payableBonus(25, 25)).toBe(25);
  });

  it("[P4-07] start eligibility: kill switch, shop off, staff, earned today, plays used up, else eligible", () => {
    const base = {
      rewardsOn: true,
      shopEnabled: true,
      isStaff: false,
      earnedToday: false,
      eligibleToday: 0,
      cap: 10,
    };
    expect(startEligibility(base)).toBe("eligible");
    expect(startEligibility({ ...base, eligibleToday: 9 })).toBe("eligible"); // the 10th
    expect(startEligibility({ ...base, eligibleToday: 10 })).toBe("used_up"); // the 11th is practice
    expect(startEligibility({ ...base, rewardsOn: false })).toBe("off");
    expect(startEligibility({ ...base, shopEnabled: false })).toBe("off");
    expect(startEligibility({ ...base, isStaff: true })).toBe("staff");
    // Today's bonus at this shop is pending or paid: no rewarded play spent on it.
    expect(startEligibility({ ...base, earnedToday: true })).toBe("earned_today");
    expect(startEligibility({ ...base, earnedToday: true, eligibleToday: 10 })).toBe(
      "earned_today",
    );
  });
});
