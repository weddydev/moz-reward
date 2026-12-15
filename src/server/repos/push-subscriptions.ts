import "server-only";
import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { pushSubscriptions } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * A signed-in user's own Web Push subscriptions (P3-07, security design MUSTs 6–8). Every statement runs under the
 * customer scope's RLS: only the caller's rows, inserted or re-bound only for the caller's own live session. Moving an
 * endpoint from another user goes only through the `push_subscription_move` definer (0099). The endpoint and keys
 * are never returned to callers that log or queue them (MUST 5).
 */
export type PushKeys = { p256dh: string; auth: string };

/** One subscribe at a time per user, so the ≤ 10 limit holds under parallel subscribes (MUST 8). */
export async function lockOwnPushSubscriptions(
  scope: CustomerScope,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`push_subscriptions:${scope.userId}`}, 0))`,
      ),
    tx,
  );
}

/**
 * The definer's answer for this endpoint: null = new to us; an id = the caller's (already theirs, or just moved
 * from another account because the browser sent the same keys). Another browser's keys raise 23505.
 */
export async function moveOwnPushSubscription(
  scope: CustomerScope,
  tx: Transaction,
  input: { id: string; endpoint: string; keys: PushKeys; sessionId: string },
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string | null }>(
        sql`SELECT public.push_subscription_move(${input.id}::uuid, ${input.endpoint}, ${input.keys.p256dh},
              ${input.keys.auth}, ${input.sessionId}::uuid) AS id`,
      ),
    tx,
  );
  return row?.id ?? null;
}

export async function insertOwnPushSubscription(
  scope: CustomerScope,
  tx: Transaction,
  input: { id: string; endpoint: string; keys: PushKeys; sessionId: string },
): Promise<void> {
  // Raw SQL: the dates stay server-owned (moz_app may insert only these six columns, and Drizzle would name them all).
  await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth)
        VALUES (${input.id}::uuid, ${scope.userId}::uuid, ${input.sessionId}::uuid, ${input.endpoint},
                ${input.keys.p256dh}, ${input.keys.auth})`),
    tx,
  );
}

/** The caller's own subscription with this endpoint (RLS and the user id: never another account's), or null. */
export async function findOwnPushSubscription(
  scope: CustomerScope,
  tx: Transaction,
  endpoint: string,
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, scope.userId)),
        ),
    tx,
  );
  return row?.id ?? null;
}

/** Re-binds the caller's own subscription to this session (and the browser's current keys); stamps last use. */
export async function rebindOwnPushSubscription(
  scope: CustomerScope,
  tx: Transaction,
  input: { id: string; keys: PushKeys; sessionId: string },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(pushSubscriptions)
        .set({
          sessionId: input.sessionId,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          lastUsedAt: sql`now()`,
        })
        .where(and(eq(pushSubscriptions.id, input.id), eq(pushSubscriptions.userId, scope.userId))),
    tx,
  );
}

/** Keeps the caller's newest `max` subscriptions (by when they were made) and deletes the rest; returns how many went. */
export async function pruneOwnPushSubscriptions(
  scope: CustomerScope,
  tx: Transaction,
  max: number,
): Promise<number> {
  return withScope(
    scope,
    async (q) => {
      const keep = q
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, scope.userId))
        .orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id))
        .limit(max);
      const gone = await q
        .delete(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.userId, scope.userId), notInArray(pushSubscriptions.id, keep)),
        )
        .returning({ id: pushSubscriptions.id });
      return gone.length;
    },
    tx,
  );
}

/** Removes the caller's subscription with this endpoint (this device); false when there was none of theirs. */
export async function deleteOwnPushSubscription(
  scope: CustomerScope,
  endpoint: string,
  tx?: Transaction,
): Promise<boolean> {
  const gone = await withScope(
    scope,
    (q) =>
      q
        .delete(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, scope.userId)),
        )
        .returning({ id: pushSubscriptions.id }),
    tx,
  );
  return gone.length > 0;
}

/** Removes the caller's subscriptions tied to this session (P5-02: a restore, or a browser that lost its own). */
export async function deleteOwnPushSubscriptionsOfSession(
  scope: CustomerScope,
  sessionId: string,
  tx?: Transaction,
): Promise<number> {
  const gone = await withScope(
    scope,
    (q) =>
      q
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.sessionId, sessionId),
            eq(pushSubscriptions.userId, scope.userId),
          ),
        )
        .returning({ id: pushSubscriptions.id }),
    tx,
  );
  return gone.length;
}

/** The caller's subscriptions: id, the push service's host only, and dates (devices list, DSAR shape; MUST 5). */
export async function listOwnPushDevices(
  scope: CustomerScope,
): Promise<{ id: string; host: string; createdAt: Date; lastUsedAt: Date }[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({
        id: pushSubscriptions.id,
        host: sql<string>`split_part(split_part(${pushSubscriptions.endpoint}, '://', 2), '/', 1)`,
        createdAt: pushSubscriptions.createdAt,
        lastUsedAt: pushSubscriptions.lastUsedAt,
      })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, scope.userId))
      .orderBy(desc(pushSubscriptions.createdAt)),
  );
  return rows;
}
