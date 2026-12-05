import "server-only";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { feedback } from "@/server/db/schema";
import { withScope } from "./_base";

/** Stores the caller's feedback; the same key again stores nothing. The membership's lock is the caller's. */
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
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .insert(feedback)
        .values(row)
        .onConflictDoNothing({ target: [feedback.membershipId, feedback.idempotencyKey] }),
    tx,
  );
}
