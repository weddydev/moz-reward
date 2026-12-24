import "server-only";
import { BUSY_RETRY_AFTER_SEC, dbFailureKind, pgError } from "@/server/db/pg-error";
import { AppError, ERROR_MESSAGES } from "@/server/errors";
import { captureBusy } from "@/server/observability/busy";

/**
 * C-209 (P2-16): the database failures a shop decision answers itself. Not a "use server" module (that file may
 * export actions only), so the unit tests can reach it.
 */

/**
 * Approve, owner approve and scan award: the shop's receipt counter is queued (DECISIONS 8 Dec "C-209 fixed"). The
 * copy carries the retry hint (`BUSY_RETRY_AFTER_SEC`): an action's result has no Retry-After, and no client backs
 * off by itself. The form keeps what was typed and the member taps again.
 */
export const SHOP_BUSY =
  "The shop is busy with other approvals, so nothing was recorded. Please try again in a few seconds.";

/**
 * Runs a decision's service call inside the action's handler. A deadlock or serialisation failure (two decisions
 * on the same rows) answers CONFLICT, as before. A lock wait past the receipt counter's 3 s cap (55P03) or a
 * statement past the 5 s web timeout (57014) answers busy (UNAVAILABLE): the transaction rolls back whole, so the
 * request stays open and nothing was recorded. Anything else is re-thrown (the template's INTERNAL).
 * Only the handler is wrapped: an error at COMMIT happens after it returned, is not mapped and stays INTERNAL,
 * since the outcome is then unknown and "nothing was recorded" could be untrue.
 */
export async function decisionDbErrors<T>(
  work: () => Promise<T>,
  ctx: { action: string; shopId: string; requestId: string; busyMessage?: string },
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const kind = dbFailureKind(err);
    if (kind === "contention") throw new AppError("CONFLICT");
    if (kind === "busy") {
      captureBusy({
        action: ctx.action,
        shopId: ctx.shopId,
        requestId: ctx.requestId,
        group: "decisions",
        sqlstate: pgError(err).code ?? "unknown",
      });
      throw new AppError("UNAVAILABLE", ctx.busyMessage ?? ERROR_MESSAGES.UNAVAILABLE, undefined, {
        retryAfterSec: BUSY_RETRY_AFTER_SEC,
      });
    }
    throw err;
  }
}
