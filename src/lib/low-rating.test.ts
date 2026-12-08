import { expect, it } from "vitest";
import { alertsShop, isLowRating, LOW_RATING_ALERTS_PER_DAY } from "./low-rating";

it("[P3-03] only 1 and 2 stars alert the shop", () => {
  expect([1, 2, 3, 4, 5].filter(isLowRating)).toEqual([1, 2]);
});

it("[P3-14] a shop hears of its first 30 low ratings of a UK day; one past that is in the inbox only", () => {
  expect(LOW_RATING_ALERTS_PER_DAY).toBe(30);
  expect(alertsShop({ stars: 1, earlierLowToday: 0 })).toBe(true);
  expect(alertsShop({ stars: 2, earlierLowToday: 29 })).toBe(true);
  expect(alertsShop({ stars: 1, earlierLowToday: 30 })).toBe(false);
  expect(alertsShop({ stars: 3, earlierLowToday: 0 })).toBe(false);
});
