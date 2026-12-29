import "server-only";
import { eq } from "drizzle-orm";
import {
  NO_PLAN_PRICES,
  type PlanPrice,
  type PlanPrices,
  type PriceCurrency,
} from "@/lib/plan-prices";
import type { AdminScope, PublicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { planPrices } from "@/server/db/schema";
import { withScope } from "./_base";

/** The saved prices outside the UK; a currency without a row has none. Global rows, readable by every scope (0166). */
// admin-scope: global settings rows that are public on /join, not a shop read.
export async function readPlanPrices(
  scope: AdminScope | PublicScope,
  tx?: Transaction,
): Promise<PlanPrices> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          currency: planPrices.currency,
          monthly: planPrices.monthlyMinor,
          lifetime: planPrices.lifetimeMinor,
        })
        .from(planPrices),
    tx,
  );
  return {
    ...NO_PLAN_PRICES,
    ...Object.fromEntries(rows.map(({ currency, ...price }) => [currency, price])),
  };
}

/** admin-scope: an audited write of one currency's global row (admin owner only, RLS). False when there is no row. */
export async function updatePlanPrice(
  scope: AdminScope,
  tx: Transaction,
  currency: PriceCurrency,
  price: PlanPrice,
): Promise<boolean> {
  const done = await withScope(
    scope,
    (db) =>
      db
        .update(planPrices)
        .set({
          monthlyMinor: price.monthly,
          lifetimeMinor: price.lifetime,
          updatedBy: scope.userId, // updated_at is the trigger's
        })
        .where(eq(planPrices.currency, currency))
        .returning({ currency: planPrices.currency }),
    tx,
  );
  return done.length === 1;
}
