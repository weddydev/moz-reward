import "server-only";
import {
  effectiveShopStatus,
  type PlanAction,
  planAllows,
  planBlockedMessage,
  type ShopStatus,
} from "@/lib/plan-state";
import { londonDate } from "@/lib/time";
import { isViewAs, type ShopReadScope, type ShopScope } from "@/server/authz/scope";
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

/** What a dashboard page needs to show the plan and lock what it blocks (P2-10 step D). */
export type PlanView = {
  /** The effective status (dates at `now`; admin-held states as stored). */
  status: ShopStatus;
  plan: ShopPlanGate["plan"];
  /** The UK day at `now` (`YYYY-MM-DD`). */
  today: string;
  /** Why each kind of change is paused, in the shop's words, or null when allowed. */
  locks: {
    edit: string | null;
    invite: string | null;
    offer: string | null;
    drop: string | null;
    /** P3-08 (C-141): composing and scheduling an announcement. */
    announce: string | null;
  };
};

/**
 * The caller's shop's plan as a page shows it: the same read and rule as `assertPlanAllows`, so a control is
 * disabled exactly when its server action would refuse (the action's own check stays the wall). Null when the
 * shop isn't visible to the scope, and always null for an admin viewing as the shop (P2-12): support may not read
 * `plans` (0060 gives it no view-as policy), and every write is refused in a view anyway, so no plan lock is needed.
 */
export async function readPlanView(
  scope: ShopReadScope,
  now: Date = new Date(),
): Promise<PlanView | null> {
  if (isViewAs(scope)) return null;
  const gate = await readShopPlanGate(scope);
  if (!gate) return null;
  const status = effectiveStatusOf(gate, now);
  const lock = (action: PlanAction): string | null =>
    planAllows(action, status, { closedAt: gate.closedAt, now })
      ? null
      : planBlockedMessage(status);
  return {
    status,
    plan: gate.plan,
    today: londonDate(now),
    locks: {
      edit: lock("dashboard-edit"),
      invite: lock("staff-invite"),
      // P3-04 (C-137): a shop offer and a Daily Drop.
      offer: lock("offer-create"),
      drop: lock("daily-drop"),
      announce: lock("announcement"),
    },
  };
}
