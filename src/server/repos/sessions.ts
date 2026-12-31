import "server-only";
import { and, desc, eq, gt, lt, lte, ne } from "drizzle-orm";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import { SYNTHETIC_SESSION_MAX_MS, SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import type { AuthScope, CustomerScope, SystemScope } from "@/server/authz/scope";
import { sessions } from "@/server/db/schema";
import { ownedBy, poolFor, withScope } from "./_base";

/**
 * Ends every session of any user (identity layer or a system job: role change, erasure, test setup).
 * Returns how many. A signed-in user ends their own with `deleteAllOwnSessions`.
 */
export async function deleteUserSessions(
  scope: AuthScope | SystemScope,
  userId: string,
): Promise<number> {
  const rows = await poolFor(scope)
    .delete(sessions)
    .where(eq(sessions.userId, userId))
    .returning({ id: sessions.id });
  return rows.length;
}

/**
 * Ends the one session a verified cookie names (`/sign-out`, P5-14); an unknown token deletes nothing. Its push
 * subscription goes with it (foreign key). Throws when the database can't do it, so nobody is told it ended.
 */
export async function deleteSessionByToken(scope: AuthScope, token: string): Promise<void> {
  await poolFor(scope).delete(sessions).where(eq(sessions.token, token));
}

/** P5-14: ends one session the identity layer has just created and may not keep (a two-step reset overtook it). */
export async function deleteSessionById(scope: AuthScope, id: string): Promise<void> {
  await poolFor(scope).delete(sessions).where(eq(sessions.id, id));
}

/**
 * P5-12 step D (design check M1): deletes the synthetic checks' sessions started more than
 * `SYNTHETIC_SESSION_MAX_MS` ago (the health job, every minute), so a run killed before its own clean-up leaves
 * nothing behind even while the timer is off. Returns how many.
 */
export async function deleteStaleSyntheticSessions(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - SYNTHETIC_SESSION_MAX_MS);
  const rows = await poolFor(scope)
    .delete(sessions)
    .where(and(eq(sessions.userId, SYNTHETIC_USER_ID), lt(sessions.createdAt, before)))
    .returning({ id: sessions.id });
  return rows.length;
}

/**
 * W7 (C-327): ends the review account's sessions started at or before `at`, except `keepId`: the earlier ones when it
 * signs in again, those past 2 hours in the health job. Returns how many.
 */
export async function deleteReviewSessionsUpTo(
  scope: AuthScope | SystemScope,
  at: Date,
  keepId?: string,
): Promise<number> {
  const rows = await poolFor(scope)
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, REVIEW_USER_ID),
        lte(sessions.createdAt, at),
        keepId === undefined ? undefined : ne(sessions.id, keepId),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length;
}

export type SessionSummary = {
  id: string;
  userAgent: string | null;
  createdAt: Date;
  lastActiveAt: Date;
};

/**
 * The caller's own live sessions, most recently active first. Tokens and IP addresses are never selected:
 * the list is for recognising devices, and a token in a page would be a credential leak.
 */
export async function listOwnSessions(scope: CustomerScope, now: Date): Promise<SessionSummary[]> {
  return withScope(scope, (q) =>
    q
      .select({
        id: sessions.id,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        lastActiveAt: sessions.updatedAt,
      })
      .from(sessions)
      .where(ownedBy(sessions.userId, scope, gt(sessions.expiresAt, now)))
      .orderBy(desc(sessions.updatedAt)),
  );
}

/** Ends one of the caller's own sessions. Returns false when it isn't theirs or no longer exists. */
export async function deleteOwnSession(scope: CustomerScope, sessionId: string): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .delete(sessions)
      .where(and(ownedBy(sessions.userId, scope), eq(sessions.id, sessionId)))
      .returning({ id: sessions.id }),
  );
  return rows.length > 0;
}

/** Ends all of the caller's own sessions, this device included. Returns how many. */
export async function deleteAllOwnSessions(scope: CustomerScope): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.delete(sessions).where(ownedBy(sessions.userId, scope)).returning({ id: sessions.id }),
  );
  return rows.length;
}

/**
 * P5-01 (plan §4 [15]): ends the caller's own sessions except the one named ("sign out everywhere else"). The
 * service refuses a missing current id first, so this never becomes "end them all". Returns how many ended.
 */
export async function deleteOtherOwnSessions(
  scope: CustomerScope,
  currentSessionId: string,
): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q
      .delete(sessions)
      .where(ownedBy(sessions.userId, scope, ne(sessions.id, currentSessionId)))
      .returning({ id: sessions.id }),
  );
  return rows.length;
}
