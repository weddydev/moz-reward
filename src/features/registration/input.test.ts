import { describe, expect, it } from "vitest";
import { applicationInput } from "./input";

describe("[P5-14] the application form's input", () => {
  it("[P5-14] a page opened before a deploy, without a terms version, reaches the service (which says the terms changed)", () => {
    expect(applicationInput.shape.termsVersion.safeParse(undefined).success).toBe(true);
    expect(applicationInput.shape.termsVersion.safeParse("x".repeat(41)).success).toBe(false);
  });
});
