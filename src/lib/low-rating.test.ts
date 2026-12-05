import { expect, it } from "vitest";
import { isLowRating } from "./low-rating";

it("[P3-03] only 1 and 2 stars alert the shop", () => {
  expect([1, 2, 3, 4, 5].filter(isLowRating)).toEqual([1, 2]);
});
