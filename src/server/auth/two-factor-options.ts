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
  // Recovery codes (SECURITY §2): 10, single-use, stored encrypted with the AUTH_SECRET-derived key (the library
  // can't hash them). Length 10 over a 62-symbol alphabet (~59.5 bits) is the library default, pinned so an upgrade
  // can't shorten codes or change the stored format (DECISIONS "P5-07 step H4").
  backupCodeOptions: {
    amount: 10,
    length: 10,
    storeBackupCodes: "encrypted",
    allowPasswordless: false,
  },
} as const;

/** Endpoints that start or finish enrolling a second factor (C-07: only under an open staff invite). */
export const ENROL_PATHS: ReadonlySet<string> = new Set([
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-otp",
]);
