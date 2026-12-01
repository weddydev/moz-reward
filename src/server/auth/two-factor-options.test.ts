import { describe, expect, it } from "vitest";
import { ENROL_PATHS, TWO_FACTOR_OPTIONS } from "./two-factor-options";

describe("[P2-04] two-factor options are set, never left to the library (C-07, ENGINEERING §14)", () => {
  it("enabling needs a verified code and a password; no email/SMS OTP factor exists", () => {
    expect(TWO_FACTOR_OPTIONS.skipVerificationOnEnable).toBe(false);
    expect(TWO_FACTOR_OPTIONS.allowPasswordless).toBe(false);
    expect(TWO_FACTOR_OPTIONS).not.toHaveProperty("otpOptions");
    expect(TWO_FACTOR_OPTIONS.issuer).toBe("Moz Rewards");
    expect(TWO_FACTOR_OPTIONS.accountLockout).toEqual({
      enabled: true,
      maxFailedAttempts: 10,
      durationSeconds: 900,
    });
  });

  it("every endpoint that starts or finishes an enrolment is behind the invite gate, OTP verify included", () => {
    expect([...ENROL_PATHS].sort()).toEqual([
      "/two-factor/enable",
      "/two-factor/verify-otp",
      "/two-factor/verify-totp",
    ]);
  });
});
