import "server-only";
import { asc, gt, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { SystemScope } from "@/server/authz/scope";
import { shops } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * The nightly "Top 10% by spend" snapshot (P2-03, migration 0041, DECISIONS 29 Nov). The worker ranks each shop with
 * the live definer-owned ranking (`shop_top_spenders_live`, the 0040 rules) and stores the member ids; the
 * Customers directory and its tab counts read the snapshot while it is under 26 hours old. Ids only, no personal
 * data. Keyset pages over shops (`id > $last ORDER BY id`), never OFFSET, under the worker role.
 */

export const FIRST_SHOP = "00000000-0000-0000-0000-000000000000" as ShopId;

/** The next page of shop ids after `after`. */
export async function shopIdPage(
  scope: SystemScope,
  after: ShopId,
  limit: number,
): Promise<ShopId[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: shops.id })
      .from(shops)
      .where(gt(shops.id, after))
      .orderBy(asc(shops.id))
      .limit(limit),
  );
  return rows.map((r) => r.id);
}

/**
 * Ranks one shop as of `now` and stores it. A snapshot already newer than `now` is kept (a late or repeated run
 * never moves it back). Returns the number of members in the set, or null when a newer snapshot was kept.
 */
export async function refreshShopTopSpenders(
  scope: SystemScope,
  shopId: ShopId,
  now: Date,
): Promise<number | null> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(sql`
      INSERT INTO top_spender_snapshots (shop_id, as_of, membership_ids)
      SELECT ${shopId}::uuid, ${now.toISOString()}::timestamptz,
             ARRAY(SELECT t.membership_id FROM public.shop_top_spenders_live(
               ${shopId}::uuid, ${now.toISOString()}::timestamptz) t)
      ON CONFLICT (shop_id) DO UPDATE
        SET as_of = excluded.as_of, membership_ids = excluded.membership_ids
        WHERE top_spender_snapshots.as_of <= excluded.as_of
      RETURNING cardinality(membership_ids) AS n`),
  );
  const [row] = [...rows];
  return row ? row.n : null;
}
