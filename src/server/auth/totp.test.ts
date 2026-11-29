import { describe, expect, it } from "vitest";
import { base32Decode, hotp, matchTotpStep } from "./totp";

/** RFC 4226 appendix D: the shared secret "12345678901234567890" (ASCII) and its first ten HOTP values. */
const RFC_SECRET = Buffer.from("12345678901234567890", "utf8");
const RFC_CODES = [
  "755224",
  "287082",
  "359152",
  "969429",
  "338314",
  "254676",
  "287922",
  "162583",
  "399871",
  "520489",
];

describe("[P2-03] step-up TOTP math", () => {
  it("HOTP matches the RFC 4226 test vectors", () => {
    RFC_CODES.forEach((code, counter) => {
      expect(hotp(RFC_SECRET, counter)).toBe(code);
    });
  });

  it("a code matches its own step and one step either side, never two away", () => {
    const step = 1_000_000;
    const at = step * 30_000 + 5_000;
    const code = hotp(RFC_SECRET, step);
    expect(matchTotpStep(RFC_SECRET, code, at)).toBe(step);
    expect(matchTotpStep(RFC_SECRET, code, at + 30_000)).toBe(step);
    expect(matchTotpStep(RFC_SECRET, code, at - 30_000)).toBe(step);
    expect(matchTotpStep(RFC_SECRET, code, at + 60_000)).toBeNull();
    expect(matchTotpStep(RFC_SECRET, code, at - 60_000)).toBeNull();
  });

  it("anything but six digits never matches (no trimming, no padding, no longer input)", () => {
    const at = 1_000_000 * 30_000;
    const code = hotp(RFC_SECRET, 1_000_000);
    for (const bad of ["", "12345", `${code}0`, ` ${code}`, "abcdef", "12345６"]) {
      expect(matchTotpStep(RFC_SECRET, bad, at)).toBeNull();
    }
  });

  it("base32 decodes RFC 4648 text, padded or not, any case", () => {
    expect(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").toString("utf8")).toBe(
      "12345678901234567890",
    );
    expect(base32Decode("mzxw6ytboi======").toString("utf8")).toBe("foobar");
    expect(() => base32Decode("AB1C")).toThrow();
  });
});
