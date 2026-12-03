import "server-only";
import {
  effectiveShopStatus,
  type PlanAction,
  planAllows,
  planBlockedMessage,
  type ShopStatus,
} from "@/lib/plan-state";
import type { ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { readShopPlanGate, type ShopPlanGate } from "@/server/repos/plan-states";

/**
 * P2-10 server enforcement of PRODUCT §15's shop state matrix (plan `docs/phases/P2-10-plan.md` §3). Every check
 * reads the **effective** status (the plan's dates at `now`), so a lapsed plan is restricted from 00:00 UK on its
 * 8th day after expiry even before the 07:00 job stores it, and a renewal counts at once.
 */

/** The status in force now for a shop's gate (admin-held states as stored; dated ones from the plan). */
export const effectiveStatusOf = (gate: ShopPlanGate, now: Date): ShopStatus =>
  effectiveShopStatus(gate.status, gate.plan, now);

/**
 * Refuses `action` for the caller's shop when its effective status doesn't allow it: `PLAN_RESTRICTED` (402) with
 * the reason in the shop's words. Call it inside the action's transaction, before any write.
 */
export async function assertPlanAllows(
  scope: ShopScope,
  tx: Transaction,
  action: PlanAction,
  now: Date = new Date(),
): Promise<void> {
  const gate = await readShopPlanGate(scope, tx);
  if (!gate) throw new AppError("NOT_FOUND");
  const status = effectiveStatusOf(gate, now);
  if (!planAllows(action, status, { closedAt: gate.closedAt, now })) {
    throw new AppError("PLAN_RESTRICTED", planBlockedMessage(status));
  }
}
