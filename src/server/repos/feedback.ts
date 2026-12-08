import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FeedbackChip } from "@/lib/feedback";
import {
  LOW_RATING_ALERTS_PER_DAY,
  LOW_RATING_ALERTS_PER_MEMBER,
  LOW_RATING_MAX,
} from "@/lib/low-rating";
import { LONDON_TZ } from "@/lib/time";
import type { CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { feedback, feedbackReplies, memberships } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

/** Pieces of feedback the customer's shop page lists. */
export const OWN_FEEDBACK_SHOWN = 5;

export type OwnFeedback = {
  id: string;
  stars: number;
  chips: FeedbackChip[];
  note: string | null;
  createdAt: Date;
  reply: { body: string; at: Date } | null;
};

/** The caller's own feedback to one shop with its replies, the latest sent or answered first. */
export async function readOwnFeedback(
  scope: CustomerScope,
  shopId: string,
): Promise<OwnFeedback[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({
        id: feedback.id,
        stars: feedback.stars,
        chips: feedback.chips,
        note: feedback.note,
        createdAt: feedback.createdAt,
        replyBody: feedbackReplies.body,
        replyAt: feedbackReplies.createdAt,
      })
      .from(feedback)
      .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
      .leftJoin(feedbackReplies, eq(feedbackReplies.feedbackId, feedback.id))
      .where(ownedBy(memberships.userId, scope, eq(feedback.shopId, shopId)))
      .orderBy(
        sql`greatest(${feedback.createdAt}, ${feedbackReplies.createdAt}) DESC`,
        sql`${feedback.id} DESC`,
      )
      .limit(OWN_FEEDBACK_SHOWN),
  );
  return rows.map(({ replyBody, replyAt, ...row }) => ({
    ...row,
    reply: replyBody && replyAt ? { body: replyBody, at: replyAt } : null,
  }));
}

/**
 * The shop's reply text for some of the caller's own feedback (the inbox's `feedback_reply` notices, C-206): read from
 * `feedback_replies` through the caller's own memberships, so another member's feedback id finds nothing.
 */
export async function readOwnReplyBodies(
  scope: CustomerScope,
  feedbackIds: readonly string[],
): Promise<Map<string, string>> {
  if (feedbackIds.length === 0) return new Map();
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: feedbackReplies.feedbackId, body: feedbackReplies.body })
      .from(feedbackReplies)
      .innerJoin(feedback, eq(feedback.id, feedbackReplies.feedbackId))
      .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
      .where(ownedBy(memberships.userId, scope, inArray(feedback.id, [...feedbackIds]))),
  );
  return new Map(rows.flatMap((r) => (r.body ? [[r.id, r.body] as const] : [])));
}

/** Stores the caller's feedback and returns its id; the same key again stores nothing (null). The membership's lock is the caller's. */
export async function insertOwnFeedback(
  scope: CustomerScope,
  row: Pick<
    typeof feedback.$inferInsert,
    | "shopId"
    | "membershipId"
    | "stars"
    | "chips"
    | "note"
    | "aiUsed"
    | "receiptId"
    | "idempotencyKey"
  >,
  tx: Transaction,
): Promise<string | null> {
  const [added] = await withScope(
    scope,
    (q) =>
      q
        .insert(feedback)
        .values(row)
        .onConflictDoNothing({ target: [feedback.membershipId, feedback.idempotencyKey] })
        .returning({ id: feedback.id }),
    tx,
  );
  return added?.id ?? null;
}

/**
 * Locks the feedback author's account against erasure (KEY SHARE on their users row, definer `lock_feedback_account`,
 * owned by moz_rls) and says whether it is still open. Called before a note or a reply is written, so erasure either
 * waits for it and empties it, or ends first and the write is refused.
 */
export async function lockFeedbackAccount(
  scope: CustomerScope | ShopScope,
  userId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ open: boolean }>(
        sql`SELECT public.lock_feedback_account(${userId}::uuid) AS open`,
      ),
    tx,
  );
  return [...rows][0]?.open === true;
}

const earlier = alias(feedback, "earlier");

/** The shop's low ratings earlier the same UK day than the outer `feedback` row, by `(created_at, id)`. */
const lowEarlierToday = sql`${earlier.shopId} = ${feedback.shopId}
     AND ${earlier.stars} <= ${LOW_RATING_MAX}
     AND ${earlier.createdAt} >= (date_trunc('day', ${feedback.createdAt} AT TIME ZONE ${LONDON_TZ}) AT TIME ZONE ${LONDON_TZ})
     AND (${earlier.createdAt}, ${earlier.id}) < (${feedback.createdAt}, ${feedback.id})`;

/**
 * For the alert cap (P3-14, `alertsShop`): how many other members, and how many of this member's own, low ratings
 * came earlier the same UK day than the outer `feedback` row, each counted only up to its cap. From the rows
 * themselves, so a re-run or two jobs at once count the same (no counter to race).
 */
export const lowRatingsToday = {
  otherAuthorsToday: sql<number>`(SELECT count(*)::int FROM (
    SELECT DISTINCT ${earlier.membershipId} FROM ${feedback} AS "earlier"
     WHERE ${lowEarlierToday} AND ${earlier.membershipId} <> ${feedback.membershipId}
     LIMIT ${sql.raw(String(LOW_RATING_ALERTS_PER_DAY))}) AS "authors")`,
  ownLowToday: sql<number>`(SELECT count(*)::int FROM (
    SELECT 1 FROM ${feedback} AS "earlier"
     WHERE ${lowEarlierToday} AND ${earlier.membershipId} = ${feedback.membershipId}
     LIMIT ${sql.raw(String(LOW_RATING_ALERTS_PER_MEMBER))}) AS "own")`,
};

/** One piece of feedback for the worker, if `authorId` wrote it. */
export async function readFeedbackForAlert(
  scope: SystemScope,
  { feedbackId, authorId }: { feedbackId: string; authorId: string },
  tx: Transaction,
): Promise<{
  shopId: string;
  stars: number;
  createdAt: Date;
  otherAuthorsToday: number;
  ownLowToday: number;
} | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          shopId: feedback.shopId,
          stars: feedback.stars,
          createdAt: feedback.createdAt,
          ...lowRatingsToday,
        })
        .from(feedback)
        .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
        .where(and(eq(feedback.id, feedbackId), eq(memberships.userId, authorId))),
    tx,
  );
  return row ?? null;
}
