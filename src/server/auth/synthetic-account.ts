import "server-only";

/**
 * The synthetic checks' test account (P5-12 step D; DECISIONS "P5-12 step D"). Created by migration 0144, which
 * also seals it: no password, passkey, Google account, second factor, membership, staff or admin row can ever be
 * added to it, and its id and email can't change. Compile-time constants: never read from env or arguments, so
 * nothing can point the synthetic checks' session minting at another account (design check M2).
 */
export const SYNTHETIC_USER_ID = "5717e71c-c4ec-4000-8000-000000000001";
export const SYNTHETIC_EMAIL = "synthetic-check@mozrewards.invalid";

/**
 * A session of the synthetic account is refused this long after it was created (`sessionPastRoleLimit`,
 * `streamDeadline`), whatever its `expires_at` says: Better Auth's refresh moves that to 30 days on first use
 * (KI-329), and a run killed before its clean-up must not leave a long-lived session (design check M1). The health
 * job deletes any older one too.
 */
export const SYNTHETIC_SESSION_MAX_MS = 15 * 60 * 1000;
