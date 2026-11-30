import "server-only";

/**
 * The Better Auth two-factor plugin's options (P2-04 security review MEDIUM 1, ENGINEERING §14: every security
 * value set explicitly). Enabling needs the password and a verified first code; there is no email/SMS OTP factor
 * (no `otpOptions`), so `/two-factor/verify-otp` can't send codes, and it is still behind the invite gate because
 * the plugin would let it finish an enrolment.
 */
export const TWO_FACTOR_OPTIONS = {
  issuer: "Moz Rewards",
  skipVerificationOnEnable: false,
  allowPasswordless: false,
  // Backstop to our per-user backoff (staff-login.ts, 5 failures): the plugin's own DB-level lock.
  accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 15 * 60 },
} as const;

/** Endpoints that start or finish enrolling a second factor (C-07: only under an open staff invite). */
export const ENROL_PATHS: ReadonlySet<string> = new Set([
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-otp",
]);
