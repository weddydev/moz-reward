import { expect, it } from "vitest";
import {
  alertsShop,
  isLowRating,
  LOW_RATING_ALERTS_PER_DAY,
  LOW_RATING_ALERTS_PER_MEMBER,
} from "./low-rating";

it("[P3-03] only 1 and 2 stars alert the shop", () => {
  expect([1, 2, 3, 4, 5].filter(isLowRating)).toEqual([1, 2]);
});

it("[P3-14] a shop hears of 30 members' low ratings a UK day, 3 alerts each; past that is in the inbox only", () => {
  expect(LOW_RATING_ALERTS_PER_DAY).toBe(30);
  expect(LOW_RATING_ALERTS_PER_MEMBER).toBe(3);
  const row = { stars: 1, otherAuthorsToday: 0, ownLowToday: 0 };
  expect(alertsShop(row)).toBe(true);
  expect(alertsShop({ ...row, stars: 2, otherAuthorsToday: 29, ownLowToday: 2 })).toBe(true);
  expect(alertsShop({ ...row, otherAuthorsToday: 30 })).toBe(false);
  expect(alertsShop({ ...row, ownLowToday: 3 })).toBe(false);
  expect(alertsShop({ ...row, stars: 3 })).toBe(false);
});
