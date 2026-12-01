import "server-only";
import { sql } from "drizzle-orm";
import type { SystemScope } from "@/server/authz/scope";
import { poolFor } from "@/server/repos/_base";

/**
 * Device signal for the fraud rules (P1-12, PRODUCT §5 "same-device flag", COMPLIANCE §2.8: fraud and security
 * only). Session rows live in the identity layer and the worker has no auth pool (P0-20), so the comparison runs
 * inside the database: `shared_device_sessions` (migration
 * 0043, SECURITY DEFINER, EXECUTE for moz_worker only) returns a count and nothing else. No IP address or user
 * agent is returned, logged or stored by the caller. Staging MOZREWARDS-E: this used to read `sessions` through
 * an auth scope, which threw in the worker (KI-111).
 */

/**
 * How far back a session counts as "seen". Not only live sessions: an expired session row still shows the device
 * was used (signing out deletes the row, so that gap goes to P4-08's own device signals, CARRIED_LATER). Fixed in
 * the SQL function (a caller can't widen it); this constant documents it and fraud-award-check.test.ts pins both to 30.
 */
export const DEVICE_LOOKBACK_DAYS = 30;

/**
 * How many pairs of sessions of `userA` and `userB`, each active within the lookback, share both IP address and
 * user agent. A session without either value never matches (NULL = NULL is not a match). One statement, run by
 * the worker's job under its system scope.
 */
export async function sharedDeviceSessions(
  scope: SystemScope,
  userA: string,
  userB: string,
): Promise<number> {
  if (userA === userB) return 0;
  const rows = await poolFor(scope).execute<{ n: number }>(
    sql`SELECT public.shared_device_sessions(${userA}::uuid, ${userB}::uuid) AS n`,
  );
  return rows[0]?.n ?? 0;
}
