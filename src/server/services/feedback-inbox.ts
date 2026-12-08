import "server-only";
import { firstNameOf } from "@/features/wallet/view";
import type { ShopReadScope, ShopScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { notify } from "@/server/notifications/notify";
import { transaction } from "@/server/repos/_base";
import { lockFeedbackAccount } from "@/server/repos/feedback";
import {
  type InboxCursor,
  type InboxQuery,
  type InboxRow,
  insertReply,
  readFeedbackAuthor,
  readInbox,
} from "@/server/repos/feedback-inbox";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";

export const REPLY_MESSAGES = {
  again: "Someone has already replied to this feedback.",
  gone: "This customer has left, so they can't get a reply.",
} as const;

/** The Feedback page (P3-03, PRODUCT §7): the shop sees first names only. */
export async function listFeedback(
  scope: ShopReadScope,
  query: InboxQuery,
): Promise<{ rows: InboxRow[]; next: InboxCursor | null }> {
  const page = await readInbox(scope, query);
  return {
    ...page,
    rows: page.rows.map((r) => ({ ...r, customerName: firstNameOf(r.customerName) })),
  };
}

/** One reply per feedback, in the shop's name. The notice carries ids only: the text stays where erasure finds it. */
export async function replyToFeedback(
  scope: ShopScope,
  input: { feedbackId: string; body: string; ip: string },
): Promise<{ replied: true }> {
  const { feedbackId, body } = input;
  return transaction(scope, async (tx) => {
    await assertPlanAllows(scope, tx, "dashboard-edit");
    const author = await readFeedbackAuthor(scope, feedbackId, tx);
    if (!author) throw new AppError("NOT_FOUND");
    if (!author.canReceiveReply) throw new AppError("CONFLICT", REPLY_MESSAGES.gone);
    // Lock order users → memberships (migration 0113). An erasure under way finishes first (and this is refused), or
    // waits for this reply and empties it; then a leave under way finishes first and is seen, or waits.
    if (!(await lockFeedbackAccount(scope, author.userId, tx)))
      throw new AppError("CONFLICT", REPLY_MESSAGES.gone);
    if (!(await readFeedbackAuthor(scope, feedbackId, tx, { lock: true }))?.canReceiveReply)
      throw new AppError("CONFLICT", REPLY_MESSAGES.gone);
    if (!(await insertReply(scope, { feedbackId, body }, tx)))
      throw new AppError("CONFLICT", REPLY_MESSAGES.again);
    await audit(tx, {
      actor: scope,
      action: "feedback.replied",
      entity: "feedback",
      entityId: feedbackId,
      meta: { length: Array.from(body).length },
      ip: input.ip,
    });
    await notify(scope, tx, [author.userId], {
      type: "feedback_reply",
      shopId: scope.shopId,
      payload: { shopId: scope.shopId, feedbackId },
    });
    return { replied: true };
  });
}
