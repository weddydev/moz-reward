import "server-only";
import {
  type PlanPrice,
  type PlanPrices,
  PRICE_CURRENCIES,
  type PriceCurrency,
} from "@/lib/plan-prices";
import { PLAN_PRICES_INPUT } from "@/lib/plan-prices-input";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import { AppError, validationError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { readPlanPrices, updatePlanPrice } from "@/server/repos/plan-prices";
import { audit } from "./audit";

/**
 * The plan prices outside the UK (IC-5, docs/plans/countries.md release 2, step F). A saved price is only what `/join`
 * shows and what the admin's forms start from: an invoice always carries the amount the admin recorded as paid.
 */

const VISITOR = publicScope("IC-5: the plan prices /join shows are public");

export const readPublicPlanPrices = (): Promise<PlanPrices> => readPlanPrices(VISITOR);

/** Saves the whole card; only currencies that changed are written, each with its old and new price in the audit log. */
// admin-scope: an audited write of global settings rows (admin owner), not a shop read.
export async function savePlanPrices(
  scope: AdminScope,
  raw: unknown,
  ip: string,
): Promise<{ saved: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const parsed = PLAN_PRICES_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const next: PlanPrices = parsed.data;
  await transaction(scope, async (tx) => {
    const before = await readPlanPrices(scope, tx);
    const changes: Partial<Record<PriceCurrency, { from: PlanPrice; to: PlanPrice }>> = {};
    for (const c of PRICE_CURRENCIES) {
      const same = before[c].monthly === next[c].monthly && before[c].lifetime === next[c].lifetime;
      if (same) continue;
      if (!(await updatePlanPrice(scope, tx, c, next[c]))) {
        throw new Error(`plan_prices has no ${c} row`);
      }
      changes[c] = { from: before[c], to: next[c] };
    }
    if (Object.keys(changes).length === 0) return;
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
