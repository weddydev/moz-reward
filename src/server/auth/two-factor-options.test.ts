import { readFileSync } from "node:fs";
import path from "node:path";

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

  it("[P5-07] recovery codes: 10, encrypted with the AUTH_SECRET-derived key, 10 characters (SECURITY §2, §14.2)", () => {
    // amount and encrypted storage are SECURITY §2's values; length 10 (62-symbol alphabet, ~59.5 bits) pins the
    // library default so an upgrade can't shorten codes or change the stored format (DECISIONS "P5-07 step H4").
    expect(TWO_FACTOR_OPTIONS.backupCodeOptions).toEqual({
      amount: 10,
      length: 10,
      storeBackupCodes: "encrypted",
      allowPasswordless: false,
    });
    expect(TWO_FACTOR_OPTIONS.backupCodeOptions).not.toHaveProperty("customBackupCodesGenerate");
  });

  it("every endpoint that starts or finishes an enrolment is behind the invite gate, OTP verify included", () => {
    expect([...ENROL_PATHS].sort()).toEqual([
      "/two-factor/enable",
      "/two-factor/verify-otp",
      "/two-factor/verify-totp",
    ]);
  });
});

describe('[P5-07] the recovery-code bounds that rest on Better Auth constants (DECISIONS "P5-07 landing decisions" 3)', () => {
  // The accepted non-constant-time compare is bounded by "5 tries per challenge", a constant inside Better Auth,
  // not an option we set. This pins the installed source: an upgrade that changes either line fails here, so
  // the decision is revisited (constant-time compare → drop the deferral; other try limit → re-check the bound).
  it("sign-in allows 5 recovery-code tries per challenge and still compares with includes()", () => {
    const src = readFileSync(
      path.join(
        process.cwd(),
        "node_modules/better-auth/dist/plugins/two-factor/backup-codes/index.mjs",
      ),
      "utf8",
    );
    expect(src).toContain("const attempt = isSignIn ? await beginAttempt(5) : null;");
    expect(src).toContain("status: codes.includes(data.code)");
  });
});
