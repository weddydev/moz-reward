import "server-only";
import type { ShopScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { notify } from "@/server/notifications/notify";
import { transaction } from "@/server/repos/_base";
import { activeOwnerIds } from "@/server/repos/approvals";
import { humanWait, UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import {
  forgetShopRefusal,
  type RedeemGuardDecision,
  RedeemGuardUnavailable,
  releaseRedeemAttempt,
  reserveRedeemAttempt,
} from "@/server/security/redeem-guard";
import { audit } from "@/server/services/audit";

/**
 * Every code confirm (a reward's, P1-16; an offer claim's, P3-06) runs behind one guessing budget per shop and team
 * member (SECURITY §6; P3-06 plan §2).
 */

function refused(decision: Exclude<RedeemGuardDecision, { kind: "reserved" }>): AppError {
  const wait = humanWait(decision.retryAfterSec);
  const message =
    decision.kind === "shop_exhausted"
      ? `Too many wrong codes have been tried at this shop today. Confirming codes is paused for ${wait}.`
      : `Too many wrong codes. Please try again in ${wait}.`;
  return new AppError("RATE_LIMITED", message, undefined, {
    retryAfterSec: decision.retryAfterSec,
  });
}

/**
 * Reserves the attempt against `liveCodes` (the live codes it could hit), then runs the confirm. Only a committed
 * confirm gives the attempt back. Not one transaction with the guard: a refusal's audit row and owner notice must
 * commit although the confirm doesn't happen.
 */
export async function guardedConfirm<T>(
  scope: ShopScope,
  liveCodes: number,
  confirm: () => Promise<T>,
): Promise<T> {
  let decision: RedeemGuardDecision;
  try {
    decision = await reserveRedeemAttempt({
      shopId: scope.shopId,
      staffId: scope.userId,
      liveCodes,
    });
  } catch (err) {
    if (err instanceof RedeemGuardUnavailable)
      throw new AppError("UNAVAILABLE", undefined, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    throw err;
  }
  if (decision.kind !== "reserved") {
    if (decision.kind === "shop_exhausted" && decision.firstRefusal) {
      // The team member still gets the 429, whatever happens to the owners' notice.
      try {
        await pausedNotice(scope, decision.retryAfterSec);
      } catch (err) {
        log().error(
          { err, shopId: scope.shopId },
          "redeem paused notice failed; next refusal retries",
        );
        await forgetShopRefusal(scope.shopId);
      }
    }
    throw refused(decision);
  }
  const result = await confirm();
  await releaseRedeemAttempt(decision.reservation);
  return result;
}

async function pausedNotice(scope: ShopScope, retryAfterSec: number): Promise<void> {
  const until = new Date(Date.now() + retryAfterSec * 1000).toISOString();
  log().warn({ shopId: scope.shopId }, "redeem guessing budget used up");
  await transaction(scope, async (tx) => {
    await audit(tx, {
      actor: scope,
      action: "redemption.budget_exhausted",
      entity: "shop",
      entityId: scope.shopId,
      meta: { until },
    });
    await notify(scope, tx, await activeOwnerIds(scope, tx), {
      type: "redeem_codes_paused",
      shopId: scope.shopId,
      payload: { shopId: scope.shopId, until },
    });
  });
}
