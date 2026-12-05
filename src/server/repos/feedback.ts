import "server-only";
import { and, eq } from "drizzle-orm";
import type { CustomerScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { feedback, memberships } from "@/server/db/schema";
import { withScope } from "./_base";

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

/** One piece of feedback for the worker, if `authorId` wrote it. */
export async function readFeedbackForAlert(
  scope: SystemScope,
  { feedbackId, authorId }: { feedbackId: string; authorId: string },
  tx: Transaction,
): Promise<{ shopId: string; stars: number; createdAt: Date } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ shopId: feedback.shopId, stars: feedback.stars, createdAt: feedback.createdAt })
        .from(feedback)
        .innerJoin(memberships, eq(memberships.id, feedback.membershipId))
        .where(and(eq(feedback.id, feedbackId), eq(memberships.userId, authorId))),
    tx,
  );
  return row ?? null;
}
