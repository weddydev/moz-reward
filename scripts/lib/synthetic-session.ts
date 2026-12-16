import "server-only";
import { makeSignature } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import { getAuth } from "@/server/auth/auth";
import {
  SYNTHETIC_EMAIL,
  SYNTHETIC_SESSION_MAX_MS,
  SYNTHETIC_USER_ID,
} from "@/server/auth/synthetic-account";
import { systemScope } from "@/server/authz/scope";
import { dbAs } from "@/server/db/client";
import { SYNTHETIC_HEARTBEATS } from "@/server/jobs/health-monitor";
import { poolFor } from "@/server/repos/_base";
import { recordHeartbeat } from "@/server/repos/jobs";
import { deleteUserSessions } from "@/server/repos/sessions";
import { recordAudit } from "@/server/services/audit";

/**
 * The synthetic checks' session for their sealed test account (P5-12 step D; DECISIONS "P5-12 step D"; security
 * design check M1, M2, M4). CLI-only: nothing under `src/` imports this file (a unit test proves it), so no request
 * path can reach it. Never logs a token, cookie or email.
 *
 * - Before minting, the account must still be exactly what migration 0144 made: its email, not blocked or erased,
 *   and no credential, second factor, passkey, membership, staff or admin row (the seal already refuses those; this
 *   is the second wall). Anything else refuses the run, and the run's failure heartbeat raises health.synthetic.
 * - Every run first deletes the account's sessions, then mints one through Better Auth's
 *   `internalAdapter.createSession` (our session hooks run), expiring in 15 minutes. The app refuses it after
 *   15 minutes whatever Better Auth's refresh does (`sessionPastRoleLimit`), and the health job deletes older ones.
 * - Cookies are signed exactly as better-call's `setSignedCookie` does: `encodeURIComponent(token + "." + HMAC)`.
 */

const SCOPE = systemScope("synthetic checks: test account session");

/** Why the account can't be used, or null when it is still the sealed test account. */
export async function syntheticAccountProblem(): Promise<string | null> {
  const rows = await poolFor(SCOPE).execute<{
    email: string;
    blocked: boolean;
    erased: boolean;
    attached: boolean;
  }>(sql`
    SELECT u.email,
           u.blocked_at IS NOT NULL AS blocked,
           u.erased_at IS NOT NULL AS erased,
           (EXISTS (SELECT 1 FROM accounts c WHERE c.user_id = u.id)
            OR EXISTS (SELECT 1 FROM two_factors f WHERE f.user_id = u.id)
            OR EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = u.id)
            OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)
            OR EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = u.id)
            OR EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = u.id)) AS attached
      FROM users u WHERE u.id = ${SYNTHETIC_USER_ID}::uuid`);
  const row = [...rows][0];
  if (!row) return "the test account is missing (migration 0144)";
  if (row.email !== SYNTHETIC_EMAIL) return "the test account's email changed";
  if (row.blocked) return "the test account is blocked";
  if (row.erased) return "the test account is erased";
  if (row.attached) return "the test account has a credential, membership, staff or admin row";
  return null;
}

export type SyntheticSession = { cookieName: string; cookie: string };

/** Deletes the account's sessions, checks it, and mints one 15-minute session. Throws when refused. */
export async function mintSyntheticSession(now = new Date()): Promise<SyntheticSession> {
  await deleteSyntheticSessions();
  const problem = await syntheticAccountProblem();
  if (problem) throw new Error(`synthetic session refused: ${problem}`);
  const ctx = await getAuth().$context;
  const expiresAt = new Date(now.getTime() + SYNTHETIC_SESSION_MAX_MS);
  const session = await ctx.internalAdapter.createSession(
    SYNTHETIC_USER_ID,
    false,
    { expiresAt },
    true,
  );
  const signature = await makeSignature(session.token, ctx.secret);
  return {
    cookieName: ctx.authCookies.sessionToken.name,
    cookie: encodeURIComponent(`${session.token}.${signature}`),
  };
}

/** Ends every session of the test account; returns how many there were. */
export function deleteSyntheticSessions(): Promise<number> {
  return deleteUserSessions(SCOPE, SYNTHETIC_USER_ID);
}

export async function countSyntheticSessions(): Promise<number> {
  const rows = await poolFor(SCOPE).execute<{ n: string }>(
    sql`SELECT count(*) AS n FROM sessions WHERE user_id = ${SYNTHETIC_USER_ID}::uuid`,
  );
  return Number([...rows][0]?.n ?? 0);
}

/**
 * The run's result: the heartbeat health.synthetic reads (value = total ms) and one audit row, counts only
 * (design check M4: SECURITY §3 audits each system-scope run, and the minted session skips the sign-in audit hook).
 */
export async function recordSyntheticRun(r: {
  ok: boolean;
  checks: number;
  failed: number;
  ms: number;
  refused: boolean;
}): Promise<void> {
  await recordHeartbeat(SCOPE, r.ok ? SYNTHETIC_HEARTBEATS.ok : SYNTHETIC_HEARTBEATS.failed, r.ms);
  await recordAudit(dbAs("system"), {
    actorId: null,
    actorRole: "system",
    action: "synthetic.check",
    entity: "synthetic_check",
    meta: { ok: r.ok, checks: r.checks, failed: r.failed, refused: r.refused, ms: r.ms },
  });
}
