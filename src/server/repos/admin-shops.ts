import "server-only";
import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { plans } from "@/server/db/schema/billing";
import { shops } from "@/server/db/schema/core";
import { withScope } from "./_base";

/**
 * Admin shops list (P2-12, PRODUCT §16). Read only inside the caller's audited `adminRead` (the transaction is
 * passed in). admin-scope: the platform team's directory of every shop; RLS `shops_admin` allows it.
 */
export type AdminShopFilters = {
  status: ShopStatus | null;
  /** Plan type; only the admin owner may filter on it (support can't read `plans`). */
  plan: "monthly" | "lifetime" | null;
  /** Postcode area letters, e.g. "M" or "SW". */
  region: string | null;
  category: string | null;
  /** Already-escaped `%…%` pattern for names, or null; `code` matches the shop code exactly. */
  namePattern: string | null;
  code: string | null;
};

export type AdminShopCursor = { name: string; id: string };

export type AdminShopListItem = {
  id: string;
  name: string;
  tradingName: string | null;
  shopCode: string;
  category: string;
  town: string | null;
  postcode: string | null;
  status: ShopStatus;
  createdAt: Date;
};

/** The SQL expression for a shop's postcode area (the leading letters of its postcode, upper case). */
const postcodeArea = sql<string | null>`substring(upper(${shops.postcode}) from '^[A-Z]{1,2}')`;

export async function listAdminShops(
  scope: AdminScope,
  tx: Transaction,
  q: { filters: AdminShopFilters; after: AdminShopCursor | null; limit: number },
): Promise<AdminShopListItem[]> {
  // admin-scope: runs inside the caller's audited adminRead (the transaction is passed in)
  const f = q.filters;
  const search: SQL | undefined =
    f.namePattern || f.code
      ? or(
          f.namePattern ? ilike(shops.name, f.namePattern) : undefined,
          f.namePattern ? ilike(shops.tradingName, f.namePattern) : undefined,
          f.code ? eq(shops.shopCode, f.code as never) : undefined,
        )
      : undefined;
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: shops.id,
          name: shops.name,
          tradingName: shops.tradingName,
          shopCode: shops.shopCode,
          category: shops.category,
          town: shops.town,
          postcode: shops.postcode,
          status: shops.status,
          createdAt: shops.createdAt,
        })
        .from(shops)
        .where(
          and(
            f.status ? eq(shops.status, f.status) : undefined,
            f.plan
              ? sql`EXISTS (SELECT 1 FROM ${plans} WHERE ${plans.shopId} = ${shops.id} AND ${plans.type} = ${f.plan})`
              : undefined,
            f.region ? sql`${postcodeArea} = ${f.region}` : undefined,
            f.category ? eq(shops.category, f.category) : undefined,
            search,
            q.after
              ? sql`(${shops.name}, ${shops.id}) > (${q.after.name}, ${q.after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(shops.name), asc(shops.id))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => ({ ...r, id: String(r.id), shopCode: String(r.shopCode) }));
}

/** Categories in use, for the filter (small: the content-settings list in practice). */
export async function listShopCategories(scope: AdminScope, tx: Transaction): Promise<string[]> {
  // admin-scope: runs inside the caller's audited adminRead (the transaction is passed in)
  const rows = await withScope(
    scope,
    (db) =>
      db
        .selectDistinct({ category: shops.category })
        .from(shops)
        .orderBy(asc(shops.category))
        .limit(200),
    tx,
  );
  return rows.map((r) => r.category);
}
