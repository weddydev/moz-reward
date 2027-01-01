import { describe, expect, it } from "vitest";
import { NO_PLAN_PRICES, planPrice, PRICE_CURRENCIES } from "./plan-prices";
import { PLAN_PRICES_INPUT } from "./plan-prices-input";

const expected = NO_PLAN_PRICES;
const saved = { ...NO_PLAN_PRICES, SAR: { monthly: 9_500, lifetime: null } };

describe("[IC-5] plan prices outside the UK", () => {
  it("[IC-5] pounds come from code, the others only from what was saved", () => {
    expect(PRICE_CURRENCIES).toEqual(["SAR", "INR", "PKR"]);
    expect(planPrice("monthly", "GBP", saved)).toBe(1_900);
    expect(planPrice("lifetime", "GBP", saved)).toBe(29_900);
    expect(planPrice("monthly", "SAR", saved)).toBe(9_500);
    expect(planPrice("lifetime", "SAR", saved)).toBeNull();
    expect(planPrice("monthly", "INR", saved)).toBeNull();
  });

  it("[IC-5] a price may be empty; zero, part units and one over the currency's limit are refused", () => {
    const ok = (monthly: unknown) =>
      PLAN_PRICES_INPUT.safeParse({
        ...NO_PLAN_PRICES,
        SAR: { monthly, lifetime: null },
        expected,
      });
    expect(ok(null).success).toBe(true);
    expect(ok(50_000_000).success).toBe(true);
    for (const bad of [0, -1, 1.5, "95", undefined]) expect(ok(bad).success).toBe(false);
    expect(ok(50_000_001).error?.issues[0]?.message).toBe("Enter a price up to SAR\u00a0500,000.");
  });

  it("[IC-5] a price in pounds or a missing currency is refused", () => {
    const { PKR: _p, ...two } = NO_PLAN_PRICES;
    expect(PLAN_PRICES_INPUT.safeParse({ ...two, expected }).success).toBe(false);
    expect(
      PLAN_PRICES_INPUT.safeParse({
        ...NO_PLAN_PRICES,
        GBP: { monthly: 1, lifetime: 1 },
        expected,
      }).success,
    ).toBe(false);
  });

  it("[P5-14] a card that doesn't say which prices it was loaded with is refused", () => {
    expect(PLAN_PRICES_INPUT.safeParse({ ...saved, expected }).success).toBe(true);
    expect(PLAN_PRICES_INPUT.safeParse(saved).success).toBe(false);
  });

  it("[P5-14] the prices a card was loaded with have the same bounds as the saved ones", () => {
    const loaded = (monthly: unknown) =>
      PLAN_PRICES_INPUT.safeParse({
        ...saved,
        expected: { ...expected, SAR: { monthly, lifetime: null } },
      }).success;
    expect(loaded(50_000_000)).toBe(true);
    for (const bad of [0, -1, 1.5, "95", 50_000_001]) expect(loaded(bad)).toBe(false);
  });
});
