import "server-only";
import { z } from "zod";
import { activeChips, CHIP_ID, CHIPS_ACTIVE_MAX, chipsById, NOTE_MAX } from "@/lib/feedback";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { publishRealtime } from "@/server/realtime/publish";
import { insertOwnFeedback, lockFeedbackAccount } from "@/server/repos/feedback";
import { lockOwnMembershipForRequest } from "@/server/repos/point-requests";
import { isOwnReceipt } from "@/server/repos/receipts";
import { readSetting } from "./content-settings";
import { TAKES_REQUESTS } from "./point-requests";

export const FEEDBACK_MESSAGES = {
  notMember: "Join this shop to send it feedback.",
  shopAway: "This shop isn't taking feedback right now.",
  receipt: "That receipt isn't yours. Open it again and try once more.",
  erased: "Your account is being deleted, so this can't be sent.",
} as const;

const uuid = z.uuid().transform((id) => id.toLowerCase());

/**
 * The review itself, as sent to the shop and to review help. Chip ids are checked against the live `review_chips`
 * list where they are used (P4-09): a chip retired or removed since the sheet opened is dropped, not refused, so a
 * review queued offline still arrives.
 */
export const REVIEW_INPUT = {
  shopId: uuid,
  stars: z.number().int().min(1).max(5),
  chips: z.array(z.string().regex(CHIP_ID)).max(CHIPS_ACTIVE_MAX),
  note: z.string().max(NOTE_MAX),
};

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
  // Only chips on the sheet now: unknown and retired ids are dropped (P4-09 plan §2 decision 5).
  const chips = chipsById(activeChips(await readSetting("review_chips")), input.chips);
  // Erasure can't end between this and the commit, and a note written after it is refused.
  if (!(await lockFeedbackAccount(scope, scope.userId, tx)))
    throw new AppError("CONFLICT", FEEDBACK_MESSAGES.erased);
  const member = await lockOwnMembershipForRequest(scope, shopId, tx);
  if (!member) throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.notMember);
  if (!TAKES_REQUESTS.has(member.shopStatus))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.shopAway);
  const { membershipId } = member;
  if (receiptId && !(await isOwnReceipt(scope, { receiptId, membershipId }, tx)))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.receipt);
  const feedbackId = await insertOwnFeedback(
    scope,
    {
      shopId,
      membershipId,
      stars,
      chips,
      note: input.note.trim() || null,
      aiUsed: input.aiUsed,
      receiptId,
      idempotencyKey,
    },
    tx,
  );
  // The same job and the same hint for every rating (COMPLIANCE §1). The hint names nobody and no rating: the shop's
  // open dashboard and the customer's other devices only read their page again (human, 23 Dec 2026).
  if (feedbackId) {
    await writeOutbox(scope, tx, "notifications", "feedback-received", { feedbackId });
    await publishRealtime(
      scope,
      tx,
      [
        { kind: "shop", id: shopId },
        { kind: "user", id: scope.userId },
      ],
      { type: "notification", data: {} },
    );
  }
  return { sent: true };
}
