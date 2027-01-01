import "server-only";
import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import type { ShopCode, ShopId } from "@/lib/brand";
import { type CountryCode, countryName } from "@/lib/countries";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { Currency } from "@/lib/money";
import { readSocialLinks, type SocialLinks, type SocialNetwork } from "@/lib/social-links";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { users } from "@/server/db/schema/auth";
import {
  type PaymentKind,
  type PaymentMethod,
  payments,
  type PlanType,
  plans,
} from "@/server/db/schema/billing";
import { memberships, shops, shopStaff } from "@/server/db/schema/core";
import { ledgerEntries, rewards } from "@/server/db/schema/ledger";
import { shopSuspensions } from "@/server/db/schema/shop-admin";
import { withScope } from "./_base";
import { ISSUED_TYPES } from "./dashboard";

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
  code: ShopCode | null;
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
          f.code ? eq(shops.shopCode, f.code) : undefined,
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
  scope: AdminScope | SystemScope,
  tx: Transaction,
  shopId: ShopId,
  lock = false,
): Promise<{
  id: ShopId;
  name: string;
  shopCode: string;
  status: ShopStatus;
  country: string;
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
          country: shops.country,
          closedAt: shops.closedAt,
        })
        .from(shops)
        .where(eq(shops.id, shopId));
      return lock ? q.for("update") : q;
    },
    tx,
  );
  return row ? { ...row, shopCode: String(row.shopCode) } : null;
}

/**
 * Compare-and-set on the status (`… WHERE id AND status = seen`): false when another admin (or the plan job) moved
 * the shop first. `shops_status_guard` (0059) refuses any transition the rules don't allow.
 */
export async function setShopStatusFrom(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: ShopId; from: ShopStatus; to: ShopStatus },
): Promise<{ closedAt: Date | null } | null> {
  // admin-scope: one shop, by id, inside the action's audited transaction
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(shops)
        .set({ status: v.to, updatedAt: sql`now()` })
        .where(and(eq(shops.id, v.shopId), eq(shops.status, v.from)))
        .returning({ closedAt: shops.closedAt }),
    tx,
  );
  return row ?? null;
}

/** Takes one network's link off a shop: false when it isn't that link any more, or the shop is archived. */
export async function deleteSocialLink(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: ShopId; network: SocialNetwork; link: string },
): Promise<boolean> {
  // admin-scope: one shop, by id, inside the action's audited transaction
  const rows = await withScope(
    scope,
    (db) =>
      db
        .update(shops)
        .set({
          socialLinks: sql`${shops.socialLinks} - ${v.network}::text`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(shops.id, v.shopId),
            isNull(shops.archivedAt),
            sql`${shops.socialLinks} ->> ${v.network}::text = ${v.link}`,
          ),
        )
        .returning({ id: shops.id }),
    tx,
  );
  return rows.length > 0;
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

/**
 * A suspended shop's plan dates for its restore (C-144, definer `restore_shop_plan`, 0061): support may not read
 * `plans`, so the definer hands out the type and expiry of this one suspended shop only. Null = no plan, or the
 * shop isn't suspended.
 */
export async function readRestorePlan(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<{ type: PlanType; expiresOn: string | null } | null> {
  // admin-scope: the definer reads this one suspended shop's plan dates only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ plan_type: PlanType; expires_on: string | null }>(
        sql`SELECT plan_type, expires_on::text AS expires_on FROM public.restore_shop_plan(${shopId}::uuid)`,
      ),
    tx,
  );
  const row = rows[0];
  return row ? { type: row.plan_type, expiresOn: row.expires_on } : null;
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
            eq(shopStaff.shopId, shopId),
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
  scope: AdminScope | SystemScope,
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
            eq(memberships.shopId, q.shopId),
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

// ── Detail page (step D; plan §4). Each read runs inside the caller's audited adminRead (the transaction is passed in). ──

export type AdminShopProfile = {
  id: string;
  name: string;
  tradingName: string | null;
  shopCode: string;
  category: string;
  address: string[];
  phone: string | null;
  country: CountryCode;
  status: ShopStatus;
  createdAt: Date;
  closedAt: Date | null;
  archivedAt: Date | null;
  /** Only links that pass `readSocialLinks`, as on the shop's public page. */
  socialLinks: SocialLinks;
};

/** The shop's profile for its admin detail page, or null when there is no such shop. */
export async function readAdminShopProfile(
  scope: AdminScope,
  tx: Transaction,
  shopId: ShopId,
): Promise<AdminShopProfile | null> {
  // admin-scope: the one shop the detail page names, inside the caller's audited adminRead
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: shops.id,
          name: shops.name,
          tradingName: shops.tradingName,
          shopCode: shops.shopCode,
          category: shops.category,
          addressLine1: shops.addressLine1,
          addressLine2: shops.addressLine2,
          town: shops.town,
          postcode: shops.postcode,
          country: shops.country,
          phone: shops.phone,
          status: shops.status,
          createdAt: shops.createdAt,
          closedAt: shops.closedAt,
          archivedAt: shops.archivedAt,
          socialLinks: shops.socialLinks,
        })
        .from(shops)
        .where(eq(shops.id, shopId))
        .limit(1),
    tx,
  );
  if (!row) return null;
  const { addressLine1, addressLine2, town, postcode, country, socialLinks, ...rest } = row;
  return {
    ...rest,
    country,
    socialLinks: readSocialLinks(socialLinks),
    id: String(row.id),
    shopCode: String(row.shopCode),
    // DI-01: a shop outside the UK shows its country as the address's last line.
    address: [
      addressLine1,
      addressLine2,
      town,
      postcode,
      country === "GB" ? null : countryName(country),
    ].filter((l): l is string => Boolean(l && l.trim())),
  };
}

export type AdminShopStaffMember = {
  userId: string;
  name: string;
  role: "owner" | "staff";
  active: boolean;
  twoFactor: boolean;
};

/** The shop's team (names, roles, 2FA on or off), owners first; at most 100. No emails: the page doesn't need them. */
export async function listShopStaffForAdmin(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<AdminShopStaffMember[]> {
  // admin-scope: one shop's team, inside the caller's audited adminRead (RLS shop_staff_admin_read, users_admin)
  return withScope(
    scope,
    (db) =>
      db
        .select({
          userId: shopStaff.userId,
          name: users.name,
          role: shopStaff.role,
          active: shopStaff.active,
          twoFactor: users.twoFactorEnabled,
        })
        .from(shopStaff)
        .innerJoin(users, eq(users.id, shopStaff.userId))
        .where(eq(shopStaff.shopId, shopId))
        .orderBy(asc(shopStaff.role), desc(shopStaff.active), asc(users.name))
        .limit(100),
    tx,
  );
}

export type AdminShopKpis = { members: number; visits: number; gold: number; redeemed: number };

/**
 * The shop's KPIs over `[since, now)`: current members, approved visits (one `earn` row each), gold issued
 * (`ISSUED_TYPES`, as the shop's own Overview) and rewards redeemed.
 */
export async function readShopKpis(
  scope: AdminScope,
  tx: Transaction,
  q: { shopId: string; since: Date },
): Promise<AdminShopKpis> {
  // admin-scope: one shop's totals, inside the caller's audited adminRead (RLS *_admin_read)
  const since = q.since.toISOString();
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<AdminShopKpis>(sql`
        SELECT
          (SELECT count(*)::int FROM ${memberships}
            WHERE ${memberships.shopId} = ${q.shopId}::uuid AND ${memberships.leftAt} IS NULL) AS members,
          (SELECT count(*)::int FROM ${ledgerEntries}
            WHERE ${ledgerEntries.shopId} = ${q.shopId}::uuid AND ${ledgerEntries.type} = 'earn'
              AND ${ledgerEntries.createdAt} >= ${since}::timestamptz) AS visits,
          (SELECT coalesce(sum(${ledgerEntries.points}), 0)::int FROM ${ledgerEntries}
            WHERE ${ledgerEntries.shopId} = ${q.shopId}::uuid
              AND ${ledgerEntries.type} IN (${sql.join(
                ISSUED_TYPES.map((t) => sql`${t}`),
                sql`, `,
              )})
              AND ${ledgerEntries.createdAt} >= ${since}::timestamptz) AS gold,
          (SELECT count(*)::int FROM ${rewards}
            WHERE ${rewards.shopId} = ${q.shopId}::uuid AND ${rewards.redeemedAt} >= ${since}::timestamptz) AS redeemed`),
    tx,
  );
  const r = rows[0];
  return {
    members: r?.members ?? 0,
    visits: r?.visits ?? 0,
    gold: r?.gold ?? 0,
    redeemed: r?.redeemed ?? 0,
  };
}

export type AdminShopPlan = { type: PlanType; startsOn: string; expiresOn: string | null };

/** The shop's plan (admin owner/finance only: RLS `plans_admin_read`; the service asks for the owner only). */
export async function readShopPlan(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<AdminShopPlan | null> {
  // admin-scope: one shop's plan, inside the caller's audited adminRead
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({ type: plans.type, startsOn: plans.startsOn, expiresOn: plans.expiresOn })
        .from(plans)
        .where(eq(plans.shopId, shopId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

export type AdminShopPayment = {
  id: string;
  kind: PaymentKind;
  amountPence: number;
  currency: Currency;
  method: PaymentMethod;
  paidOn: string;
  periodStart: string;
  periodEnd: string | null;
};

/** The shop's payments, newest first (at most 24: two years of monthly renewals). */
export async function listShopPayments(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<AdminShopPayment[]> {
  // admin-scope: one shop's payments, inside the caller's audited adminRead (RLS payments_admin_read)
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: payments.id,
          kind: payments.kind,
          amountPence: payments.amountPence,
          currency: payments.currency,
          method: payments.method,
          paidOn: payments.paidOn,
          periodStart: payments.periodStart,
          periodEnd: payments.periodEnd,
        })
        .from(payments)
        .where(eq(payments.shopId, shopId))
        .orderBy(desc(payments.paidOn), desc(payments.createdAt))
        .limit(24),
    tx,
  );
}
