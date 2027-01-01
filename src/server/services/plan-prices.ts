import "server-only";
import {
  changedPrices,
  type PlanPrice,
  type PlanPrices,
  type PriceCurrency,
} from "@/lib/plan-prices";
import { PLAN_PRICES_INPUT } from "@/lib/plan-prices-input";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import { AppError, validationError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { lockPlanPrices, readPlanPrices, updatePlanPrice } from "@/server/repos/plan-prices";
import { audit } from "./audit";

/**
 * The plan prices outside the UK (IC-5, docs/plans/countries.md release 2, step F). A saved price is only what `/join`
 * shows and what the admin's forms start from: an invoice always carries the amount the admin recorded as paid.
 */

const VISITOR = publicScope("IC-5: the plan prices /join shows are public");

export const readPublicPlanPrices = (): Promise<PlanPrices> => readPlanPrices(VISITOR);

/** A stale card's save: nothing is written, so old prices never come back. */
export const PRICES_CHANGED_MESSAGE =
  "The prices were changed somewhere else (another person, tab or device). Reload the page to see them, then save again.";

/**
 * Saves the whole card; only currencies that changed are written, each with its old and new price in the audit log.
 * `expected` is what the form was loaded with: when the saved prices differ from it, the save is refused, unless they
 * are already the ones sent (a retry after a lost answer).
 */
// admin-scope: an audited write of global settings rows (admin owner), not a shop read.
export async function savePlanPrices(
  scope: AdminScope,
  raw: unknown,
  ip: string,
): Promise<{ saved: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const parsed = PLAN_PRICES_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const { expected, ...next } = parsed.data;
  await transaction(scope, async (tx) => {
    const before = await lockPlanPrices(scope, tx);
    const changed = changedPrices(before, next);
    if (changed.length === 0) return;
    if (changedPrices(before, expected).length > 0) {
      throw new AppError("CONFLICT", PRICES_CHANGED_MESSAGE);
    }
    const changes: Partial<Record<PriceCurrency, { from: PlanPrice; to: PlanPrice }>> = {};
    for (const c of changed) {
      if (!(await updatePlanPrice(scope, tx, c, next[c]))) {
        throw new Error(`plan_prices has no ${c} row`);
      }
      changes[c] = { from: before[c], to: next[c] };
    }
    await audit(tx, {
      actor: scope,
      action: "plan_prices.save",
      entity: "plan_prices",
      entityId: null,
      meta: { changes },
      ip,
    });
  });
  return { saved: true };
}
