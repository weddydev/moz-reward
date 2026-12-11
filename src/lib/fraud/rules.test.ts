import { describe, expect, it } from "vitest";
import {
  awardToTeamMember,
  deviceSignalCapReached,
  FRAUD_LIMITS,
  FRAUD_RULES,
  implausibleGamePattern,
  overShopAverage,
  sharedDevice,
  shopAverageRatio,
  tooManyDailyAwards,
  tooManyDailyReferrals,
  tooManyDeviceAccounts,
  tooManyWeeklyAwards,
  farFromShop,
} from "./rules";

describe("[P4-08] rule 1 award_over_shop_average: > 3× the shop's 30-day average", () => {
  // 20 awards worth 2,000 gold: an average of 100.
  const window = { windowAwards: 20, windowGold: 2_000 };

  it("[P4-08] exactly 3× the average is not flagged; 1 gold more is", () => {
    expect(FRAUD_LIMITS.shopAverageMultiple).toBe(3);
    expect(overShopAverage({ gold: 300, ...window })).toBe(false);
    expect(overShopAverage({ gold: 301, ...window })).toBe(true);
  });

  it("[P4-08] exact on an average that isn't a whole number (integer maths, no rounding)", () => {
    // 21 awards worth 1,000 gold: average 47.619…; 3× = 142.857…
    expect(overShopAverage({ gold: 142, windowAwards: 21, windowGold: 1_000 })).toBe(false);
    expect(overShopAverage({ gold: 143, windowAwards: 21, windowGold: 1_000 })).toBe(true);
  });

  it("[P4-08] silent below the minimum sample: 19 awards in the window never flag, 20 do", () => {
    expect(FRAUD_LIMITS.shopAverageMinSample).toBe(20);
    expect(overShopAverage({ gold: 10_000, windowAwards: 19, windowGold: 1_900 })).toBe(false);
    expect(overShopAverage({ gold: 10_000, windowAwards: 20, windowGold: 2_000 })).toBe(true);
  });

  it("[P4-08] a zero-gold award never flags; awards on a shop whose window holds no gold do", () => {
    expect(overShopAverage({ gold: 0, ...window })).toBe(false);
    expect(overShopAverage({ gold: 0, windowAwards: 20, windowGold: 0 })).toBe(false);
    expect(overShopAverage({ gold: 1, windowAwards: 20, windowGold: 0 })).toBe(true);
  });

  it("[P4-08] the evidence ratio is rounded to 0.1, and absent when the window holds no gold", () => {
    expect(shopAverageRatio({ gold: 1_200, windowAwards: 20, windowGold: 3_000 })).toBe(8);
    expect(shopAverageRatio({ gold: 143, windowAwards: 21, windowGold: 1_000 })).toBe(3);
    expect(shopAverageRatio({ gold: 160, windowAwards: 21, windowGold: 1_000 })).toBe(3.4);
    expect(shopAverageRatio({ gold: 1, windowAwards: 20, windowGold: 0 })).toBeNull();
  });

  it("[P4-08] stays exact past 2^53 products and refuses a non-integer input", () => {
    const big = { gold: 9_000_000_000, windowAwards: 3_000_000, windowGold: 9_000_000_000_000_000 };
    expect(overShopAverage(big)).toBe(false); // gold × n = 2.7e16 ≤ 3 × 9e15 = 2.7e16
    expect(() => overShopAverage({ gold: 1.5, ...window })).toThrow(RangeError);
    expect(() => overShopAverage({ gold: 100, windowAwards: -1, windowGold: 0 })).toThrow(
      RangeError,
    );
  });
});

describe("[P4-08] rule 2 customer_daily_awards: > 10 awards to one customer in a UK day", () => {
  it("[P4-08] the 10th award of the day is not flagged; the 11th is", () => {
    expect(FRAUD_LIMITS.customerDailyAwards).toBe(10);
    expect(tooManyDailyAwards(10)).toBe(false);
    expect(tooManyDailyAwards(11)).toBe(true);
    expect(tooManyDailyAwards(1)).toBe(false);
  });
});

describe("[P4-08] rule 3 staff_customer_weekly: one staff member > 5× the same customer in an ISO week", () => {
  it("[P4-08] the 5th award in the week is not flagged; the 6th is", () => {
    expect(FRAUD_LIMITS.staffCustomerWeekly).toBe(5);
    expect(tooManyWeeklyAwards(5)).toBe(false);
    expect(tooManyWeeklyAwards(6)).toBe(true);
  });
});

describe("[P4-08] rule 4 award_same_device: a shared device key", () => {
  it("[P4-08] 0 shared keys is not flagged; 1 is", () => {
    expect(sharedDevice({ shared: 0 })).toBe(false);
    expect(sharedDevice({ shared: 1 })).toBe(true);
    expect(sharedDevice({ shared: 3 })).toBe(true);
  });
});

describe("[P4-08] rule 5 award_to_team_member (C-98)", () => {
  it("[P4-08] a customer who isn't on the awarding shop's team is not flagged; a team member is", () => {
    expect(awardToTeamMember({ customerOnTeam: false })).toBe(false);
    expect(awardToTeamMember({ customerOnTeam: true })).toBe(true);
  });
});

describe("[P4-08] rule 6 device_many_accounts: > 3 accounts signed in on one device key in 30 days", () => {
  it("[P4-08] 3 accounts is not flagged; the 4th is", () => {
    expect(FRAUD_LIMITS.deviceAccounts).toBe(3);
    expect(FRAUD_LIMITS.deviceAccountsWindowDays).toBe(30);
    expect(tooManyDeviceAccounts(3)).toBe(false);
    expect(tooManyDeviceAccounts(4)).toBe(true);
  });
});

describe("[P4-08] rule 6b device_signal_cap: 50 new device rows for one user in a UK day", () => {
  it("[P4-08] 49 new rows is not flagged; the 50th (the cap) is", () => {
    expect(FRAUD_LIMITS.deviceSignalDailyCap).toBe(50);
    expect(deviceSignalCapReached(49)).toBe(false);
    expect(deviceSignalCapReached(50)).toBe(true);
  });
});

describe("[P4-08] rule 8 game_score_pattern: perfect ratio > 0.8 over ≥ 25 drops", () => {
  it("[P4-08] ratio exactly 0.8 is not flagged; 0.81 is", () => {
    expect(implausibleGamePattern({ perfects: 80, drops: 100 })).toBe(false);
    expect(implausibleGamePattern({ perfects: 81, drops: 100 })).toBe(true);
    expect(implausibleGamePattern({ perfects: 20, drops: 25 })).toBe(false);
    expect(implausibleGamePattern({ perfects: 21, drops: 25 })).toBe(true);
  });

  it("[P4-08] 24 drops is never flagged, even all perfect; 25 can be", () => {
    expect(FRAUD_LIMITS.gamePatternMinDrops).toBe(25);
    expect(implausibleGamePattern({ perfects: 24, drops: 24 })).toBe(false);
    expect(implausibleGamePattern({ perfects: 25, drops: 25 })).toBe(true);
  });
});

describe("[P4-08] rule 9 referral_velocity: > 3 qualifying referrals per referrer in a UK day", () => {
  it("[P4-08] the 3rd qualifying referral of the day is not flagged; the 4th is", () => {
    expect(FRAUD_LIMITS.referralsPerDay).toBe(3);
    expect(tooManyDailyReferrals(3)).toBe(false);
    expect(tooManyDailyReferrals(4)).toBe(true);
  });
});

describe("[P4-08] rule 10 request_far_from_shop: > 3.0 km with a position accurate to 1 km", () => {
  it("[P4-08] 3.0 km is not flagged; 3.1 km is", () => {
    expect(farFromShop({ distanceKm: 3, accuracyM: 50 })).toBe(false);
    expect(farFromShop({ distanceKm: 3.1, accuracyM: 50 })).toBe(true);
  });

  it("[P4-08] accuracy 1,000 m counts; 1,001 m is too vague and stays silent", () => {
    expect(farFromShop({ distanceKm: 40, accuracyM: 1_000 })).toBe(true);
    expect(farFromShop({ distanceKm: 40, accuracyM: 1_001 })).toBe(false);
  });
});

describe("[P4-08] rule names", () => {
  it("[P4-08] keep the names existing flags already use", () => {
    expect(FRAUD_RULES.awardSameDevice).toBe("award_same_device");
    expect(FRAUD_RULES.gameScoreImplausible).toBe("game_score_implausible");
    expect(FRAUD_RULES.referralSelf).toBe("referral_self");
    expect(new Set(Object.values(FRAUD_RULES)).size).toBe(Object.values(FRAUD_RULES).length);
  });

  it("[P4-08] counts must be whole, non-negative numbers", () => {
    expect(() => tooManyDailyAwards(10.5)).toThrow(RangeError);
    expect(() => tooManyWeeklyAwards(-1)).toThrow(RangeError);
    expect(() => tooManyDeviceAccounts(Number.NaN)).toThrow(RangeError);
    expect(() => implausibleGamePattern({ perfects: 26, drops: 25 })).toThrow(RangeError);
  });
});
