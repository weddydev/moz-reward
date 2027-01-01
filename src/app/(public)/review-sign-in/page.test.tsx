import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ open: false }));
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/server/auth/review-access", () => ({
  reviewAccessOpen: () => Promise.resolve(access.open),
}));

import ReviewSignInPage, { metadata } from "./page";

/** W7 part 5 (C-327, docs/plans/review-account.md W1, W2): the page exists only while the switch is on. */
describe("[P5-13] the reviewers' sign-in page", () => {
  beforeEach(() => {
    access.open = false;
  });

  it("[P5-13] answers 404 while the reviewers' sign-in is closed", async () => {
    await expect(ReviewSignInPage()).rejects.toThrow("NOT_FOUND");
  });

  it("[P5-13] shows the form while it is open", async () => {
    access.open = true;
    expect(isValidElement(await ReviewSignInPage())).toBe(true);
  });

  it("[P5-13] asks search engines to leave it out", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
