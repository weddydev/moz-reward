import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { type CountryCode, countryName } from "@/lib/countries";
import type { Currency } from "@/lib/money";
import { LONDON_TZ } from "@/lib/time";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  applications,
  invoices,
  type PaymentKind,
  type PaymentMethod,
  payments,
  type PlanType,
  plans,
  shops,
  shopStaff,
  shopTaxNumbers,
  users,
} from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * Plans and payments decided by admins (P2-09, P2-10): the activation's plan row and payment, renewals (one per
 * request id, CR-H1), the shop's billing facts and the Plans list. Migration 0053 holds the walls (RLS: who reads
 * and writes what; H1 activation-bound inserts; append-only money records). Every function runs in the caller's
 * transaction (`tx`); the services decide, audit and write the outbox there. Inserts into the 0053 tables are raw
 * SQL naming only the granted columns (KI-78: Drizzle names every column). Invoices: `invoices.ts`; the admin
 * review of applications: `application-reviews.ts`.
 */

export const LONDON_TODAY = sql`(now() AT TIME ZONE ${LONDON_TZ})::date`;

/** admin-scope: the activation's plan row for the new shop (H1 policy). */
export async function insertPlan(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; type: PlanType; startsOn: string; expiresOn: string | null },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO plans (shop_id, type, starts_on, expires_on)
        VALUES (${v.shopId}, ${v.type}, ${v.startsOn}::date, ${v.expiresOn}::date)`),
    tx,
  );
}

/** admin-scope: an audited payment record, as the caller (RLS recorded_by = app_user_id()). */
export async function insertPayment(
  scope: AdminScope,
  tx: Transaction,
  v: {
    id: string;
    shopId: string;
    kind: PaymentKind;
    amountPence: number;
    /** The currency of the shop's country (payments_guard, 0165, refuses any other). */
    currency: Currency;
    method: PaymentMethod;
    reference: string | null;
    paidOn: string;
    periodStart: string;
    periodEnd: string | null;
    /** A renewal's request id (UNIQUE, 0058); null for an activation. */
    requestId?: string | null;
  },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO payments (id, shop_id, kind, amount_pence, currency, method, reference, paid_on, period_start,
                              period_end, recorded_by, request_id)
        VALUES (${v.id}, ${v.shopId}, ${v.kind}, ${v.amountPence}, ${v.currency}, ${v.method}, ${v.reference},
                ${v.paidOn}::date, ${v.periodStart}::date, ${v.periodEnd}::date, ${scope.userId},
                ${v.requestId ?? null}::uuid)`),
    tx,
  );
}

export type RecordedRenewal = {
  shopId: string;
  paymentId: string;
  periodStart: string;
  periodEnd: string;
  invoiceId: string;
  invoiceNumber: string;
  amountPence: number;
  currency: Currency;
  method: string;
  reference: string | null;
  paidOn: string;
};

/** The renewal already recorded under a request id (CR-H1), with its invoice; null if none. Owner/finance (RLS). */
// admin-scope: one payment by its unique request id, for the admin who is re-sending that same renewal.
export async function readRenewalByRequest(
  scope: AdminScope,
  requestId: string,
): Promise<RecordedRenewal | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({
        shopId: payments.shopId,
        paymentId: payments.id,
        periodStart: payments.periodStart,
        periodEnd: payments.periodEnd,
        invoiceId: invoices.id,
        invoiceNumber: invoices.number,
        amountPence: payments.amountPence,
        currency: payments.currency,
        method: payments.method,
        reference: payments.reference,
        paidOn: payments.paidOn,
      })
      .from(payments)
      .innerJoin(invoices, eq(invoices.paymentId, payments.id))
      .where(and(eq(payments.requestId, requestId), eq(payments.kind, "renewal")))
      .limit(1),
  );
  if (!row?.periodEnd) return null;
  return { ...row, periodEnd: row.periodEnd };
}

export type RenewedPlan = { periodStart: string; previousExpiry: string; expiresOn: string };

/**
 * Renewal under the plan's row lock (M3): `months` from the later of today (UK) and the old expiry, computed in
 * SQL. Null = no monthly plan for that shop (none, or lifetime: the caller tells them apart).
 * admin-scope: an audited renewal of one shop's plan (owner/finance).
 */
export async function renewMonthlyPlan(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; months: number },
): Promise<RenewedPlan | null> {
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ period_start: string; previous_expiry: string; expires_on: string }>(sql`
        WITH old AS (
          SELECT p.shop_id, p.expires_on, greatest(${LONDON_TODAY}, p.expires_on) AS period_start
            FROM plans p WHERE p.shop_id = ${v.shopId} AND p.type = 'monthly' FOR UPDATE)
        UPDATE plans SET expires_on = (old.period_start + make_interval(months => ${v.months}))::date,
                         expiry_set_on = ${LONDON_TODAY}
          FROM old WHERE plans.shop_id = old.shop_id
        RETURNING old.period_start::text AS period_start, old.expires_on::text AS previous_expiry,
                  plans.expires_on::text AS expires_on`),
    tx,
  );
  const row = rows[0];
  return row
    ? {
        periodStart: row.period_start,
        previousExpiry: row.previous_expiry,
        expiresOn: row.expires_on,
      }
    : null;
}

export type ShopForBilling = {
  id: string;
  name: string;
  status: string;
  country: CountryCode;
  /** Outside the UK only, and only when the shop gave one (IC-5). */
  taxNumber: string | null;
  legalName: string;
  address: string;
  planType: PlanType | null;
  /** The oldest active owner's email; null while the owner invite isn't accepted yet. */
  ownerEmail: string | null;
  /** The approved application's email (the activation's billing email). */
  applicationEmail: string | null;
};

const joinAddress = (parts: (string | null)[]): string =>
  parts.filter((p): p is string => Boolean(p && p.trim())).join(", ");

/** admin-scope: the one shop a renewal is recorded for (owner/finance), not a cross-shop listing. */
export async function readShopForBilling(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<ShopForBilling | null> {
  return withScope(
    scope,
    async (db) => {
      const [shop] = await db
        .select({
          id: shops.id,
          name: shops.name,
          tradingName: shops.tradingName,
          status: shops.status,
          addressLine1: shops.addressLine1,
          addressLine2: shops.addressLine2,
          town: shops.town,
          postcode: shops.postcode,
          country: shops.country,
          taxNumber: shopTaxNumbers.taxNumber,
          planType: plans.type,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
        .leftJoin(shopTaxNumbers, eq(shopTaxNumbers.shopId, shops.id))
        .where(eq(shops.id, shopId as ShopId))
        .limit(1);
      if (!shop) return null;
      const [owner] = await db
        .select({ email: users.email })
        .from(shopStaff)
        .innerJoin(users, eq(users.id, shopStaff.userId))
        .where(
          and(
            eq(shopStaff.shopId, shopId),
            eq(shopStaff.role, "owner"),
            eq(shopStaff.active, true),
          ),
        )
        .orderBy(asc(shopStaff.createdAt))
        .limit(1);
      const [application] = await db
        .select({ email: applications.email })
        .from(applications)
        .where(eq(applications.shopId, shopId))
        .limit(1);
      return {
        id: shop.id,
        name: shop.tradingName ?? shop.name,
        status: shop.status,
        country: shop.country,
        taxNumber: shop.taxNumber,
        legalName: shop.name,
        address: joinAddress([
          shop.addressLine1,
          shop.addressLine2,
          shop.town,
          shop.postcode,
          shop.country === "GB" ? null : countryName(shop.country),
        ]),
        planType: shop.planType,
        ownerEmail: owner?.email ?? null,
        applicationEmail: application?.email ?? null,
      };
    },
    tx,
  );
}

export type PlanListItem = {
  shopId: string;
  shopName: string;
  shopCode: string;
  shopStatus: string;
  /** IC-5: the renewal is in this country's currency. */
  country: CountryCode;
  type: PlanType;
  startsOn: string;
  expiresOn: string | null;
};

/**
 * Plans for the Plans & payments page: soonest expiry first (lifetime last), keyset on (expires_on, shop_id).
 * admin-scope: the finance list of every shop's plan, inside the caller's audited adminRead.
 */
export async function listPlans(
  scope: AdminScope,
  tx: Transaction,
  q: { type: PlanType | null; limit: number; offset: number },
): Promise<PlanListItem[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({
          shopId: plans.shopId,
          shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          shopCode: shops.shopCode,
          shopStatus: shops.status,
          country: shops.country,
          type: plans.type,
          startsOn: plans.startsOn,
          expiresOn: plans.expiresOn,
        })
        .from(plans)
        .innerJoin(shops, eq(shops.id, plans.shopId))
        .where(q.type ? eq(plans.type, q.type) : undefined)
        .orderBy(sql`${plans.expiresOn} ASC NULLS LAST`, asc(plans.shopId))
        .limit(q.limit)
        .offset(q.offset),
    tx,
  );
}
