import "server-only";
import { eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import type { ShopReadScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { feedback, feedbackReplies, memberships, receipts } from "@/server/db/schema";
import { inShop, transaction, withScope } from "./_base";
import { memberCards } from "./point-requests";

/** The shop's side of private feedback (P3-03): read and reply. No app role can change or delete it. */
export const INBOX_PAGE_MAX = 50;

export type InboxCursor = { at: string; id: string };

type FeedbackRow = typeof feedback.$inferSelect;
type ReplyRow = typeof feedbackReplies.$inferSelect;
type ReceiptRow = typeof receipts.$inferSelect;

/** The schema's own column types (P3-14, ENGINEERING §2), plus what the joins add. */
export type InboxRow = Pick<FeedbackRow, "id" | "stars" | "chips" | "note" | "createdAt"> & {
  /** Null for an erased customer ("Former member"). */
  customerName: string | null;
  customerLeft: boolean;
  /** Set when the customer wrote it from a receipt. */
  receipt: { number: ReceiptRow["number"]; at: ReceiptRow["createdAt"] } | null;
  lastVisitAt: (typeof memberships.$inferSelect)["lastVisitAt"];
  /** A null `body` is a reply to a customer who was erased since. */
  reply: { body: ReplyRow["body"]; at: ReplyRow["createdAt"] } | null;
};

export type InboxQuery = {
  id?: string;
  stars?: number;
  since?: Date;
  replied?: boolean;
  before?: InboxCursor | null;
  limit: number;
};

/** One page of the scoped shop's feedback, newest first, with the customers' full names (the service shortens them). */
export async function readInbox(
  scope: ShopReadScope,
  query: InboxQuery,
): Promise<{ rows: InboxRow[]; next: InboxCursor | null }> {
  const limit = Math.min(Math.max(1, Math.trunc(query.limit)), INBOX_PAGE_MAX);
  const { before } = query;
  return transaction(scope, async (tx) => {
    const found = await tx
      .select({
        id: feedback.id,
        stars: feedback.stars,
        chips: feedback.chips,
        note: feedback.note,
        createdAt: feedback.createdAt,
        at: sql<string>`${feedback.createdAt}::text`,
        userId: memberships.userId,
        leftAt: memberships.leftAt,
        lastVisitAt: memberships.lastVisitAt,
        receiptNumber: receipts.number,
        receiptAt: receipts.createdAt,
        replyBody: feedbackReplies.body,
        replyAt: feedbackReplies.createdAt,
      })
      .from(feedback)
      .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
      .leftJoin(receipts, eq(receipts.id, feedback.receiptId))
      .leftJoin(feedbackReplies, eq(feedbackReplies.feedbackId, feedback.id))
      .where(
        inShop(
          feedback.shopId,
          scope,
          query.id ? eq(feedback.id, query.id) : undefined,
          query.stars ? eq(feedback.stars, query.stars) : undefined,
          query.since ? gte(feedback.createdAt, query.since) : undefined,
          query.replied === undefined
            ? undefined
            : query.replied
              ? isNotNull(feedbackReplies.feedbackId)
              : isNull(feedbackReplies.feedbackId),
          before
            ? sql`(${feedback.createdAt}, ${feedback.id}) < (${before.at}::timestamptz, ${before.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(sql`${feedback.createdAt} DESC`, sql`${feedback.id} DESC`)
      .limit(limit + 1);
    const page = found.slice(0, limit);
    const names = await memberCards(scope, tx, [...new Set(page.map((r) => r.userId))]);
    const last = page.at(-1);
    return {
      rows: page.map((r) => ({
        id: r.id,
        stars: r.stars,
        chips: r.chips,
        note: r.note,
        createdAt: r.createdAt,
        customerName: names.get(r.userId)?.name ?? null,
        customerLeft: r.leftAt !== null,
        receipt:
          r.receiptNumber !== null && r.receiptAt !== null
            ? { number: r.receiptNumber, at: r.receiptAt }
            : null,
        lastVisitAt: r.lastVisitAt,
        reply: r.replyAt ? { body: r.replyBody, at: r.replyAt } : null,
      })),
      next: found.length > limit && last ? { at: last.at, id: last.id } : null,
    };
  });
}

/** All time, whatever the filters. `average` has one decimal; null without any feedback. */
export async function readRatingSummary(
  scope: ShopReadScope,
): Promise<{ count: number; average: number | null }> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        count: sql<number>`count(*)::int`,
        average: sql<string | null>`round(avg(${feedback.stars}), 1)`,
      })
      .from(feedback)
      .where(inShop(feedback.shopId, scope)),
  );
  return { count: row?.count ?? 0, average: row?.average ? Number(row.average) : null };
}

/**
 * Who wrote a piece of the scoped shop's feedback, or null. With `lock`, the membership stays locked `FOR SHARE`
 * until the reply commits (P3-14): a leave under way finishes first and is seen here, or waits for the reply; so the
 * notice's policy (current members only) can't refuse it after this check. The reply reads it unlocked first and
 * locks the author's account (`lockFeedbackAccount`) before the locked read: lock order users → memberships
 * (migration 0113).
 */
export async function readFeedbackAuthor(
  scope: ShopScope,
  feedbackId: string,
  tx: Transaction,
  { lock = false }: { lock?: boolean } = {},
): Promise<{ userId: string; canReceiveReply: boolean } | null> {
  const [row] = await withScope(
    scope,
    (q) => {
      const read = q
        .select({ userId: memberships.userId, leftAt: memberships.leftAt })
        .from(feedback)
        .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
        .where(inShop(feedback.shopId, scope, eq(feedback.id, feedbackId)));
      return lock ? read.for("share", { of: memberships }) : read;
    },
    tx,
  );
  if (!row) return null;
  // An erased customer has no card.
  const card = (await memberCards(scope, tx, [row.userId])).get(row.userId);
  return { userId: row.userId, canReceiveReply: row.leftAt === null && card !== undefined };
}

/** False when the feedback already has a reply. */
export async function insertReply(
  scope: ShopScope,
  input: { feedbackId: string; body: string },
  tx: Transaction,
): Promise<boolean> {
  const added = await withScope(
    scope,
    (q) =>
      q
        .insert(feedbackReplies)
        .values({ ...input, shopId: scope.shopId, repliedBy: scope.userId })
        .onConflictDoNothing({ target: feedbackReplies.feedbackId })
        .returning({ id: feedbackReplies.feedbackId }),
    tx,
  );
  return added.length > 0;
}
