import "server-only";
import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { plans } from "@/server/db/schema/billing";
import { memberships, shops, shopStaff } from "@/server/db/schema/core";
import { shopSuspensions } from "@/server/db/schema/shop-admin";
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

// ── Suspend, restore, close (step B; plan §2). The caller's transaction holds the audit row and the notices. ──────

/**
 * The shop an admin action is about: its stored status, code and closing time (admin read, RLS
 * `shops_admin_read`). `lock`: the action's row lock, so two admins' actions on one shop run one after the other.
 */
export async function readShopForAction(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
  lock = false,
): Promise<{
  id: string;
  name: string;
  shopCode: string;
  status: ShopStatus;
  closedAt: Date | null;
} | null> {
  // admin-scope: the one shop the admin is acting on, read inside the action's audited transaction
  const [row] = await withScope(
    scope,
    (db) => {
      const q = db
        .select({
          id: shops.id,
          name: shops.name,
          shopCode: shops.shopCode,
          status: shops.status,
          closedAt: shops.closedAt,
        })
        .from(shops)
        .where(eq(shops.id, shopId as never));
      return lock ? q.for("update") : q;
    },
    tx,
  );
  return row ? { ...row, id: String(row.id), shopCode: String(row.shopCode) } : null;
}

/**
 * Compare-and-set on the status (`… WHERE id AND status = seen`): false when another admin (or the plan job) moved
 * the shop first. `shops_status_guard` (0056) refuses any transition the rules don't allow.
 */
export async function setShopStatusFrom(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; from: ShopStatus; to: ShopStatus },
): Promise<{ closedAt: Date | null } | null> {
  // admin-scope: one shop, by id, inside the action's audited transaction
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(shops)
        .set({ status: v.to, updatedAt: sql`now()` })
        .where(and(eq(shops.id, v.shopId as never), eq(shops.status, v.from)))
        .returning({ closedAt: shops.closedAt }),
    tx,
  );
  return row ?? null;
}

/** Opens the shop's suspension (the time is the database's; one open row per shop). */
export async function openSuspension(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; shopId: string; reason: string },
): Promise<void> {
  // admin-scope: one row for the shop being suspended, inside the action's audited transaction
  await withScope(
    scope,
    (db) =>
      db.insert(shopSuspensions).values({
        id: v.id,
        shopId: v.shopId,
        suspendedBy: scope.userId,
        reason: v.reason,
      }),
    tx,
  );
}

/**
 * Ends the shop's open suspension and gives still-valid rewards the suspended time back (C-109, definer
 * `restore_shop_rewards`). Returns the rewards moved, or null when no suspension was open.
 */
export async function endSuspension(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; reason: string },
): Promise<number | null> {
  // admin-scope: the definer acts on this one shop's open suspension only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ moved: number }>(
        sql`SELECT public.restore_shop_rewards(${v.shopId}::uuid, ${v.reason}) AS moved`,
      ),
    tx,
  );
  const moved = rows[0]?.moved ?? -1;
  return moved < 0 ? null : moved;
}

/** The shop's suspension history, newest first (detail page; at most 50). */
export async function listSuspensions(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<
  {
    id: string;
    suspendedAt: Date;
    reason: string;
    restoredAt: Date | null;
    restoreReason: string | null;
  }[]
> {
  // admin-scope: one shop's history, inside the caller's audited adminRead
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: shopSuspensions.id,
          suspendedAt: shopSuspensions.suspendedAt,
          reason: shopSuspensions.reason,
          restoredAt: shopSuspensions.restoredAt,
          restoreReason: shopSuspensions.restoreReason,
        })
        .from(shopSuspensions)
        .where(eq(shopSuspensions.shopId, shopId))
        .orderBy(desc(shopSuspensions.suspendedAt))
        .limit(50),
    tx,
  );
}

/** The shop's active owners (the status notice and its email go to them), at most 100. */
export async function activeOwnerIds(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<string[]> {
  // admin-scope: one shop's owners, for the notice the action writes
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({ userId: shopStaff.userId })
        .from(shopStaff)
        .where(
          and(
            eq(shopStaff.shopId, shopId as never),
            eq(shopStaff.role, "owner"),
            eq(shopStaff.active, true),
          ),
        )
        .limit(100),
    tx,
  );
  return rows.map((r) => r.userId);
}

/** One page of a shop's current members (keyset by user id), for the closure notices. */
export async function currentMemberIdsPage(
  scope: AdminScope,
  tx: Transaction,
  q: { shopId: string; after: string | null; limit: number },
): Promise<string[]> {
  // admin-scope: one closed shop's members, in bounded pages, for the closure notice
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.shopId, q.shopId as never),
            isNull(memberships.leftAt),
            q.after ? sql`${memberships.userId} > ${q.after}::uuid` : undefined,
          ),
        )
        .orderBy(asc(memberships.userId))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => r.userId);
}
