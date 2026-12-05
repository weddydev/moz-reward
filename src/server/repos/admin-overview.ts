import "server-only";
import { sql } from "drizzle-orm";
import { type OverviewAggregates, overviewAggregatesSchema } from "@/lib/admin-overview";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";

/**
 * The admin Overview's numbers (P2-15 plan §6; design check LOW 2): one call of the definer `admin_overview()` (0087,
 * owner `moz_admin_overview`: aggregates only, column grants without personal columns, NULL for every section the
 * caller's admin role may not see). An answer of the wrong shape throws: the page shows its error state, never
 * partial numbers.
 * admin-scope: platform-wide aggregates for the admin console, inside the caller's audited adminRead.
 */
export async function readOverviewAggregates(
  scope: AdminScope,
  tx: Transaction,
): Promise<OverviewAggregates> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ overview: unknown }>(sql`SELECT public.admin_overview() AS overview`),
    tx,
  );
  return overviewAggregatesSchema.parse(rows[0]?.overview);
}
