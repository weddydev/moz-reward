import { describe, expect, it } from "vitest";
import { completePasswordResetInput, requestPasswordResetInput } from "./password-reset-input";

describe("[P5-14] inputs of the forgotten password pages", () => {
  const ask = { email: "sam@shop.test", turnstileToken: "t" };
  const use = { token: "A".repeat(43), password: "a brand new passphrase" };

  it("takes what the pages send; the address is trimmed", () => {
    expect(requestPasswordResetInput.parse({ ...ask, email: " Sam@shop.test " }).email).toBe(
      "Sam@shop.test",
    );
    expect(completePasswordResetInput.parse(use)).toEqual(use);
  });

  it("caps every string and refuses anything extra", () => {
    const long = `${"a".repeat(250)}@shop.test`;
    for (const bad of [
      { ...ask, email: long },
      { ...ask, email: "not-an-email" },
      { ...ask, turnstileToken: "t".repeat(4097) },
      { ...ask, userId: "x" },
    ]) {
      expect(requestPasswordResetInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [
      { ...use, token: "A".repeat(129) },
      { ...use, password: "a".repeat(257) },
      { ...use, email: "sam@shop.test" },
    ]) {
      expect(completePasswordResetInput.safeParse(bad).success).toBe(false);
    }
  });

  it("lets a token of the wrong shape and a short password through to the service, which has the words for them", () => {
    expect(completePasswordResetInput.safeParse({ token: "x", password: "short" }).success).toBe(
      true,
    );
  });
});
