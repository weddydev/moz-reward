import "server-only";
import { and, gt, inArray, sql } from "drizzle-orm";
import { authScope } from "@/server/authz/scope";
import { sessions } from "@/server/db/schema";
import { poolFor } from "@/server/repos/_base";
import { privilegedSessionMaxMs } from "./privileged";
import { reviewAccessOpen } from "./review-access";
import { REVIEW_SESSION_MAX_MS, REVIEW_USER_ID } from "./review-account";
import { SYNTHETIC_SESSION_MAX_MS, SYNTHETIC_USER_ID } from "./synthetic-account";

/**
 * Session facts for long-lived realtime streams (P1-10, ARCHITECTURE §7). The stream hub re-checks every open
 * stream's session on each heartbeat in **one** query for the whole process, so a signed-out, revoked or
 * expired session (incl. every session a role change deletes, migration 0006) loses its stream within one
 * heartbeat, at a cost that does not grow with the number of streams.
 */
const STREAMS = authScope("realtime: are the sessions behind open streams still valid");

/** Postgres caps bind parameters; the hub's id list is chunked well below that. */
const CHUNK = 1_000;

/** The subset of `sessionIds` that still exist and have not expired. */
export async function validStreamSessions(sessionIds: string[]): Promise<Set<string>> {
  const valid = new Set<string>();
  const ids = sessionIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = await poolFor(STREAMS)
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(inArray(sessions.id, ids.slice(i, i + CHUNK)), gt(sessions.expiresAt, sql`now()`)),
      );
    for (const r of rows) valid.add(r.id);
  }
  return valid;
}

/**
 * When a stream must close even if its session row lives on: staff sessions end after 12 h and admin sessions
 * after 2 h, the break-glass owner's after 30 min (SECURITY §2, the same rule as `sessionPastRoleLimit`). Customers have no role limit here: their
 * session's own expiry is checked by `validStreamSessions`.
 */
export async function streamDeadline(userId: string, sessionCreatedAt: Date): Promise<number> {
  if (userId === SYNTHETIC_USER_ID) return sessionCreatedAt.getTime() + SYNTHETIC_SESSION_MAX_MS;
  // W7: switched off with a stream open, the health job deletes the session and the next heartbeat ends the stream.
  if (userId === REVIEW_USER_ID)
    return (await reviewAccessOpen()) ? sessionCreatedAt.getTime() + REVIEW_SESSION_MAX_MS : 0;
  const maxMs = await privilegedSessionMaxMs(userId, STREAMS);
  return maxMs === null ? Number.POSITIVE_INFINITY : sessionCreatedAt.getTime() + maxMs;
}
