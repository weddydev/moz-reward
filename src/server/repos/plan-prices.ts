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

const PRICE_COLUMNS = {
  currency: planPrices.currency,
  monthly: planPrices.monthlyMinor,
  lifetime: planPrices.lifetimeMinor,
};
const byCurrency = (rows: Array<{ currency: string } & PlanPrice>): PlanPrices => ({
  ...NO_PLAN_PRICES,
  ...Object.fromEntries(rows.map(({ currency, ...price }) => [currency, price])),
});

/** The saved prices outside the UK; a currency without a row has none. Global rows, readable by every scope (0166). */
// admin-scope: global settings rows that are public on /join, not a shop read.
export async function readPlanPrices(
  scope: AdminScope | PublicScope,
  tx?: Transaction,
): Promise<PlanPrices> {
  const rows = await withScope(scope, (db) => db.select(PRICE_COLUMNS).from(planPrices), tx);
  return byCurrency(rows);
}

/** The saved prices under their rows' locks, in one order: a second save waits here and then reads the first one's. */
// admin-scope: the admin owner's own save of the global rows (RLS), not a shop read.
export async function lockPlanPrices(scope: AdminScope, tx: Transaction): Promise<PlanPrices> {
  const rows = await withScope(
    scope,
    (db) => db.select(PRICE_COLUMNS).from(planPrices).orderBy(planPrices.currency).for("update"),
    tx,
  );
  return byCurrency(rows);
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
