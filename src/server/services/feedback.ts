import "server-only";
import { chipsById } from "@/lib/feedback";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { insertOwnFeedback } from "@/server/repos/feedback";
import { lockOwnMembershipForRequest } from "@/server/repos/point-requests";
import { isOwnReceipt } from "@/server/repos/receipts";
import { TAKES_REQUESTS } from "./point-requests";

export const FEEDBACK_MESSAGES = {
  notMember: "Join this shop to send it feedback.",
  shopAway: "This shop isn't taking feedback right now.",
  receipt: "That receipt isn't yours. Open it again and try once more.",
} as const;

/**
 * "Send to the shop privately" (PRODUCT §7, COMPLIANCE §1): the same for every rating, and it earns nothing. One row
 * per idempotency key.
 */
export async function sendFeedback(
  scope: CustomerScope,
  input: {
    shopId: string;
    stars: number;
    chips: readonly string[];
    note: string;
    aiUsed: boolean;
    receiptId: string | null;
    idempotencyKey: string;
  },
  tx: Transaction,
): Promise<{ sent: true }> {
  const { shopId, stars, receiptId, idempotencyKey } = input;
  const member = await lockOwnMembershipForRequest(scope, shopId, tx);
  if (!member) throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.notMember);
  if (!TAKES_REQUESTS.has(member.shopStatus))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.shopAway);
  const { membershipId } = member;
  if (receiptId && !(await isOwnReceipt(scope, { receiptId, membershipId }, tx)))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.receipt);
  await insertOwnFeedback(
    scope,
    {
      shopId,
      membershipId,
      stars,
      chips: chipsById(input.chips),
      note: input.note.trim() || null,
      aiUsed: input.aiUsed,
      receiptId,
      idempotencyKey,
    },
    tx,
  );
  return { sent: true };
}
