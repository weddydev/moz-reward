import "server-only";

/**
 * Why a staff/admin account's lockout notice was sent (P0-06, P0-19; SECURITY §2). Its own module, free of React:
 * the job registry (imported by web code) validates the `email:staff-lockout` payload with it.
 * - "password": wrong passwords; the next sign-in needs a security check, only the trying device is paused.
 * - "second-factor": the password was right but the codes were wrong; code entry is paused.
 */
export const LOCKOUT_REASONS = ["password", "second-factor"] as const;
export type LockoutReason = (typeof LOCKOUT_REASONS)[number];
