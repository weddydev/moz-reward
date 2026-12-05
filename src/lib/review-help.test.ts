import { describe, expect, it } from "vitest";
import {
  parseReviewHelpDaily,
  REVIEW_HELP_DAILY,
  reviewHelpDailyInput,
  textToReviewHelpDaily,
} from "./review-help";

describe("[P3-02b] review help's daily drafts per customer", () => {
  it.each([1, 5, 12, 20])("%j is stored as it is", (value) => {
    expect(parseReviewHelpDaily(value)).toBe(value);
  });

  it.each([undefined, null, 0, 21, -1, 2.5, "5", { perUser: 5 }, [5], Number.NaN])(
    "%j falls back to 5",
    (value) => {
      expect(parseReviewHelpDaily(value)).toBe(REVIEW_HELP_DAILY.fallback);
    },
  );

  it("the form's input takes 1 to 20 whole and nothing else", () => {
    expect(reviewHelpDailyInput.safeParse({ perUser: 1 }).success).toBe(true);
    expect(reviewHelpDailyInput.safeParse({ perUser: 20 }).success).toBe(true);
    for (const perUser of [0, 21, 3.5, "3"]) {
      expect(reviewHelpDailyInput.safeParse({ perUser }).success).toBe(false);
    }
    expect(reviewHelpDailyInput.safeParse({ perUser: 3, extra: 1 }).success).toBe(false);
  });

  it.each([
    ["7", 7],
    [" 20 ", 20],
    ["1", 1],
    ["0", null],
    ["21", null],
    ["3.5", null],
    ["", null],
    ["100", null],
    ["-2", null],
  ] as const)("form text %j → %j", (text, n) => {
    expect(textToReviewHelpDaily(text)).toBe(n);
  });
});
