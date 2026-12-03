import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { mainRewardOf, type ProgrammeRules } from "@/lib/loyalty/programme";
import type { ApplicationPayload } from "@/lib/registration-fields";
import { LONDON_TZ } from "@/lib/time";
import type { AdminScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  adminMembers,
  applicationNotes,
  applications,
  type InvoiceCustomer,
  invoices,
  type InvoiceSupplier,
  invoiceSettings,
  loyaltyPrograms,
  type PaymentKind,
  type PaymentMethod,
  payments,
  type PlanType,
  plans,
  shops,
  shopStaff,
  staffInvites,
  users,
} from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * Shop applications decided by admins, plans, payments and invoices (P2-09). Migration 0053 holds the walls
 * (RLS: who reads and writes what; H1 activation-bound inserts; append-only money records; the gap-free counter).
 * Every function runs in the caller's transaction (`tx`); the services decide, audit and write the outbox there.
 * Inserts into the 0053 tables are raw SQL naming only the granted columns (KI-78: Drizzle names every column).
 */

const LONDON_TODAY = sql`(now() AT TIME ZONE ${LONDON_TZ})::date`;

export type ApplicationStatus = "pending" | "approved" | "rejected";

export type ApplicationListItem = {
  id: string;
  businessName: string;
  email: string;
  plan: PlanType;
  status: ApplicationStatus;
  town: string | null;
  createdAt: Date;
  /** `created_at::text`, microseconds kept: the keyset cursor (a JS Date would drop them and skip rows). */
  cursorAt: string;
};

/** The last row's `created_at` exactly as Postgres printed it, and its id. */
export type ApplicationCursor = { at: string; id: string };

/**
 * One page of applications, newest first (keyset on created_at, id).
 * admin-scope: the admin applications inbox, read inside the caller's audited adminRead transaction.
 */
export async function listApplications(
  scope: AdminScope,
  tx: Transaction,
  q: { status: ApplicationStatus; after: ApplicationCursor | null; limit: number },
): Promise<ApplicationListItem[]> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: applications.id,
          businessName: applications.businessName,
          email: applications.email,
          plan: applications.plan,
          status: applications.status,
          town: sql<string | null>`${applications.payload}->>'town'`,
          createdAt: applications.createdAt,
          cursorAt: sql<string>`${applications.createdAt}::text`,
        })
        .from(applications)
        .where(
          and(
            eq(applications.status, q.status),
            q.after
              ? sql`(${applications.createdAt}, ${applications.id}) < (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(applications.createdAt), desc(applications.id))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => ({ ...r, status: r.status as ApplicationStatus }));
}

/** Counts per status for the inbox tabs. admin-scope: the inbox's own tab counts, in the audited read. */
export async function countApplications(
  scope: AdminScope,
  tx: Transaction,
): Promise<Record<ApplicationStatus, number>> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({ status: applications.status, n: sql<number>`count(*)::int` })
        .from(applications)
        .groupBy(applications.status),
    tx,
  );
  const out: Record<ApplicationStatus, number> = { pending: 0, approved: 0, rejected: 0 };
  for (const r of rows) out[r.status as ApplicationStatus] = r.n;
  return out;
}

export type ApplicationDetail = {
  id: string;
  email: string;
  businessName: string;
  plan: PlanType;
  payload: ApplicationPayload;
  status: ApplicationStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  shopId: string | null;
  createdAt: Date;
};

/** One application. admin-scope: the detail view, inside the caller's audited adminRead (M6). */
export async function readApplication(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<ApplicationDetail | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: applications.id,
          email: applications.email,
          businessName: applications.businessName,
          plan: applications.plan,
          payload: applications.payload,
          status: applications.status,
          reviewedBy: applications.reviewedBy,
          reviewedAt: applications.reviewedAt,
          rejectionReason: applications.rejectionReason,
          shopId: applications.shopId,
          createdAt: applications.createdAt,
        })
        .from(applications)
        .where(eq(applications.id, id))
        .limit(1),
    tx,
  );
  return row ? { ...row, status: row.status as ApplicationStatus } : null;
}

export type ApplicationNote = {
  id: string;
  authorName: string | null;
  body: string;
  createdAt: Date;
};

/** An application's notes, oldest first. admin-scope: notes of the application being viewed (audited read). */
export async function listApplicationNotes(
  scope: AdminScope,
  tx: Transaction,
  applicationId: string,
): Promise<ApplicationNote[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: applicationNotes.id,
          authorName: users.name,
          body: applicationNotes.body,
          createdAt: applicationNotes.createdAt,
        })
        .from(applicationNotes)
        .leftJoin(users, eq(users.id, applicationNotes.authorId))
        .where(eq(applicationNotes.applicationId, applicationId))
        .orderBy(asc(applicationNotes.createdAt), asc(applicationNotes.id)),
    tx,
  );
}

/** admin-scope: an audited admin write of one note, as the caller (RLS author_id = app_user_id()). */
export async function insertApplicationNote(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; applicationId: string; body: string },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO application_notes (id, application_id, author_id, body)
        VALUES (${v.id}, ${v.applicationId}, ${scope.userId}, ${v.body})`),
    tx,
  );
}

/**
 * Rejects a pending application (one statement; RLS: owner/support, as the caller, now()). Null = not pending
 * (already decided) or not allowed. admin-scope: an audited decision on one application.
 */
export async function rejectPendingApplication(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; reason: string },
): Promise<{ id: string } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(applications)
        .set({
          status: "rejected",
          rejectionReason: v.reason,
          reviewedBy: scope.userId,
          reviewedAt: sql`now()`,
        })
        .where(and(eq(applications.id, v.id), eq(applications.status, "pending")))
        .returning({ id: applications.id }),
    tx,
  );
  return row ?? null;
}

/**
 * Step 1 of an activation: approves a pending application and names its new shop, in one statement under the
 * row lock (M1). Null = already handled (a second or concurrent activation, or a rejected one).
 * admin-scope: an audited decision on one application.
 */
export async function approvePendingApplication(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; shopId: string },
): Promise<{ email: string; payload: ApplicationPayload } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(applications)
        .set({
          status: "approved",
          shopId: v.shopId,
          reviewedBy: scope.userId,
          reviewedAt: sql`now()`,
        })
        .where(and(eq(applications.id, v.id), eq(applications.status, "pending")))
        .returning({ email: applications.email, payload: applications.payload }),
    tx,
  );
  return row ?? null;
}

/** Whether an email belongs to an admin member (M5: such an applicant is refused). admin-scope: one email check. */
export async function emailIsAdmin(
  scope: AdminScope,
  tx: Transaction,
  email: string,
): Promise<boolean> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({ id: adminMembers.userId })
        .from(adminMembers)
        .innerJoin(users, eq(users.id, adminMembers.userId))
        .where(eq(users.email, email))
        .limit(1),
    tx,
  );
  return Boolean(row);
}

/**
 * The new shop's first loyalty programme (version 1, a template's rules), by the activating admin (H1 policy
 * loyalty_programs_admin_activate). admin-scope: an audited activation write of the new shop's own row.
 */
export async function insertFirstProgramme(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; rules: ProgrammeRules },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.insert(loyaltyPrograms).values({
        shopId: v.shopId,
        version: 1,
        earnMode: v.rules.earnMode,
        earnRate: v.rules.earnRate,
        ingotSize: v.rules.ingotSize,
        mainReward: mainRewardOf(v.rules.mainReward),
        milestones: v.rules.milestones,
        streak: v.rules.streak,
        tiers: v.rules.tiers,
        expiryMonths: v.rules.expiryMonths,
        rewardValidDays: v.rules.rewardValidDays,
        activeFrom: sql`now()`,
        rewardsFrom: sql`now()`,
        createdBy: scope.userId,
      }),
    tx,
  );
}

/** The owner invite (token hash only; the mail job mints the token it sends). admin-scope: activation write. */
export async function insertOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; shopId: string; email: string; tokenHash: string },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.insert(staffInvites).values({
        id: v.id,
        shopId: v.shopId,
        email: v.email,
        role: "owner",
        perAwardLimit: null,
        tokenHash: v.tokenHash,
        expiresAt: sql`now() + interval '7 days'`,
        invitedBy: scope.userId,
      }),
    tx,
  );
}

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
        INSERT INTO payments (id, shop_id, kind, amount_pence, method, reference, paid_on, period_start,
                              period_end, recorded_by, request_id)
        VALUES (${v.id}, ${v.shopId}, ${v.kind}, ${v.amountPence}, ${v.method}, ${v.reference},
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
      })
      .from(payments)
      .innerJoin(invoices, eq(invoices.paymentId, payments.id))
      .where(and(eq(payments.requestId, requestId), eq(payments.kind, "renewal")))
      .limit(1),
  );
  if (!row?.periodEnd) return null;
  return { ...row, periodEnd: row.periodEnd };
}

/**
 * The next invoice number: +1 on the single counter row (insert 1 the first time). The row lock orders
 * concurrent issuers; a rollback gives the number back (gap-free). Call it last, right before the invoice insert.
 * admin-scope: the counter is a global row, not another shop's data.
 */
export async function takeInvoiceSeq(scope: AdminScope, tx: Transaction): Promise<number> {
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ last: string | number }>(sql`
        INSERT INTO invoice_counter (id, last) VALUES (1, 1)
        ON CONFLICT (id) DO UPDATE SET last = invoice_counter.last + 1
        RETURNING last`),
    tx,
  );
  const last = Number(rows[0]?.last);
  if (!Number.isSafeInteger(last) || last < 1)
    throw new Error("invoice counter returned no number");
  return last;
}

export type NewInvoice = {
  id: string;
  number: string;
  seq: number;
  shopId: string;
  paymentId: string;
  supplyDate: string;
  description: string;
  totalPence: number;
  netPence: number;
  vatPence: number | null;
  vatRateBps: number | null;
  supplier: InvoiceSupplier;
  customer: InvoiceCustomer;
  billingEmail: string;
};

/** admin-scope: an audited invoice issue (owner/finance); issued_on is the UK day of the transaction. */
export async function insertInvoice(
  scope: AdminScope,
  tx: Transaction,
  v: NewInvoice,
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO invoices (id, number, seq, shop_id, payment_id, issued_on, supply_date, description,
                              total_pence, net_pence, vat_pence, vat_rate_bps, supplier, customer, billing_email)
        VALUES (${v.id}, ${v.number}, ${v.seq}, ${v.shopId}, ${v.paymentId}, ${LONDON_TODAY},
                ${v.supplyDate}::date, ${v.description}, ${v.totalPence}, ${v.netPence}, ${v.vatPence},
                ${v.vatRateBps}, ${JSON.stringify(v.supplier)}::jsonb, ${JSON.stringify(v.customer)}::jsonb,
                ${v.billingEmail})`),
    tx,
  );
}

export type InvoiceSettings = {
  supplierName: string;
  supplierAddress: string;
  companyNumber: string;
  vatRegistered: boolean;
  vatNumber: string | null;
  vatRateBps: number | null;
};

/** The supplier's invoice details, or null when never set. admin-scope: a global settings row (owner/finance). */
export async function readInvoiceSettings(
  scope: AdminScope,
  tx?: Transaction,
): Promise<(InvoiceSettings & { updatedAt: Date }) | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          supplierName: invoiceSettings.supplierName,
          supplierAddress: invoiceSettings.supplierAddress,
          companyNumber: invoiceSettings.companyNumber,
          vatRegistered: invoiceSettings.vatRegistered,
          vatNumber: invoiceSettings.vatNumber,
          vatRateBps: invoiceSettings.vatRateBps,
          updatedAt: invoiceSettings.updatedAt,
        })
        .from(invoiceSettings)
        .where(eq(invoiceSettings.id, 1))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * admin-scope: an audited write of the global invoice settings row (admin owner only, H2). Raw SQL: the INSERT
 * names only the granted columns (Drizzle would list `updated_at` too, which moz_app may not insert).
 */
export async function saveInvoiceSettings(
  scope: AdminScope,
  tx: Transaction,
  v: InvoiceSettings,
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO invoice_settings (id, supplier_name, supplier_address, company_number, vat_registered,
                                      vat_number, vat_rate_bps, updated_by)
        VALUES (1, ${v.supplierName}, ${v.supplierAddress}, ${v.companyNumber}, ${v.vatRegistered},
                ${v.vatNumber}, ${v.vatRateBps}, ${scope.userId})
        ON CONFLICT (id) DO UPDATE SET
          supplier_name = EXCLUDED.supplier_name, supplier_address = EXCLUDED.supplier_address,
          company_number = EXCLUDED.company_number, vat_registered = EXCLUDED.vat_registered,
          vat_number = EXCLUDED.vat_number, vat_rate_bps = EXCLUDED.vat_rate_bps,
          updated_by = EXCLUDED.updated_by, updated_at = now()`),
    tx,
  );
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

export type ActivatedShop = {
  id: string;
  shopCode: string;
  name: string;
  status: string;
  /** Null when the reader can't see plans (support: RLS `plans_admin_read` is owner/finance). */
  planType: PlanType | null;
  startsOn: string | null;
  expiresOn: string | null;
};

/**
 * The shop an approved application became, for the decided application's outcome card.
 * admin-scope: the one shop named by the application being viewed, inside the caller's audited adminRead (M6).
 */
export async function readActivatedShop(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<ActivatedShop | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: shops.id,
          shopCode: shops.shopCode,
          name: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          status: shops.status,
          planType: plans.type,
          startsOn: plans.startsOn,
          expiresOn: plans.expiresOn,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
        .where(eq(shops.id, shopId as ShopId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

export type OpenOwnerInvite = { id: string; email: string; expiresAt: Date; sendCount: number };

/**
 * The shop's open owner invite while the shop has no active owner: the one an admin owner/support may re-send (M5),
 * else null. The re-send itself still goes through `staff_invites_admin_reissue` in the `email:shop-activated` job.
 * admin-scope: the one shop named by the application being viewed or re-sent, inside the caller's audited read/write.
 */
export async function readOpenOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<OpenOwnerInvite | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: staffInvites.id,
          email: staffInvites.email,
          expiresAt: staffInvites.expiresAt,
          sendCount: staffInvites.sendCount,
        })
        .from(staffInvites)
        .where(
          and(
            eq(staffInvites.shopId, shopId as ShopId),
            eq(staffInvites.role, "owner"),
            sql`${staffInvites.acceptedAt} IS NULL`,
            sql`${staffInvites.revokedAt} IS NULL`,
            sql`NOT EXISTS (SELECT 1 FROM ${shopStaff} s WHERE s.shop_id = ${staffInvites.shopId}
                              AND s.role = 'owner' AND s.active)`,
          ),
        )
        .orderBy(desc(staffInvites.createdAt))
        .limit(1),
    tx,
  );
  return row ?? null;
}

export type ShopForBilling = {
  id: string;
  name: string;
  status: string;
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
          planType: plans.type,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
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
        legalName: shop.name,
        address: joinAddress([shop.addressLine1, shop.addressLine2, shop.town, shop.postcode]),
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

export type InvoiceListItem = {
  id: string;
  number: string;
  shopId: string;
  shopName: string;
  issuedOn: string;
  totalPence: number;
  pdfReady: boolean;
};

/** Newest invoices, optionally one shop's. admin-scope: finance list inside the caller's audited adminRead. */
export async function listInvoices(
  scope: AdminScope,
  tx: Transaction,
  q: { shopId: string | null; limit: number; offset: number },
): Promise<InvoiceListItem[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: invoices.id,
          number: invoices.number,
          shopId: invoices.shopId,
          shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          issuedOn: invoices.issuedOn,
          totalPence: invoices.totalPence,
          pdfReady: sql<boolean>`${invoices.pdfKey} IS NOT NULL`,
        })
        .from(invoices)
        .innerJoin(shops, eq(shops.id, invoices.shopId))
        .where(q.shopId ? eq(invoices.shopId, q.shopId) : undefined)
        .orderBy(desc(invoices.seq))
        .limit(q.limit)
        .offset(q.offset),
    tx,
  );
}

export type InvoiceRecord = typeof invoices.$inferSelect;

/**
 * One invoice as the scope may see it (RLS: admin owner/finance any; a shop's owner its own shop's only).
 * admin-scope: one invoice by id for a download or its PDF job (owner/finance), never a listing.
 */
export async function readInvoice(
  scope: AdminScope | ShopScope,
  invoiceId: string,
  tx?: Transaction,
): Promise<InvoiceRecord | null> {
  const [row] = await withScope(
    scope,
    (db) => db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1),
    tx,
  );
  return row ?? null;
}

/** The worker's PDF columns (moz_worker: UPDATE(pdf_key, pdf_ready_at, emailed_at) only). */
export async function recordInvoicePdf(
  scope: SystemScope,
  invoiceId: string,
  key: string,
): Promise<void> {
  await withScope(scope, (db) =>
    db
      .update(invoices)
      .set({ pdfKey: key, pdfReadyAt: sql`coalesce(${invoices.pdfReadyAt}, now())` })
      .where(eq(invoices.id, invoiceId)),
  );
}

/**
 * Claims the invoice's one mail: stamps emailed_at only while it is still empty (the guard lives in the UPDATE),
 * in the caller's transaction with the outbox row. False = already claimed (a retried job sends nothing).
 */
export async function claimInvoiceMail(
  scope: SystemScope,
  tx: Transaction,
  invoiceId: string,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .update(invoices)
        .set({ emailedAt: sql`now()` })
        .where(
          and(
            eq(invoices.id, invoiceId),
            sql`${invoices.emailedAt} IS NULL`,
            sql`${invoices.pdfKey} IS NOT NULL`,
          ),
        )
        .returning({ id: invoices.id }),
    tx,
  );
  return rows.length === 1;
}

/** The invoice mail's facts, read by the worker (system scope). */
export async function readInvoiceForMail(
  scope: SystemScope,
  invoiceId: string,
): Promise<{
  number: string;
  shopId: string;
  shopName: string;
  totalPence: number;
  issuedOn: string;
  billingEmail: string;
} | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({
        number: invoices.number,
        shopId: invoices.shopId,
        shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
        totalPence: invoices.totalPence,
        issuedOn: invoices.issuedOn,
        billingEmail: invoices.billingEmail,
      })
      .from(invoices)
      .innerJoin(shops, eq(shops.id, invoices.shopId))
      .where(eq(invoices.id, invoiceId))
      .limit(1),
  );
  return row ?? null;
}

/** An invoice PDF's one key in the private bucket (the job writes it; downloads follow no other key). */
export const invoicePdfKey = (row: { id: string; shopId: string }): string =>
  `invoices/${row.shopId}/${row.id}.pdf`;

export type OwnerInviteForMail = {
  id: string;
  shopId: string;
  email: string;
  open: boolean;
  shopName: string;
  shopCode: string;
  ownerName: string | null;
};

/**
 * The activation mail's facts for one owner invite: the invite, its shop, and the applicant's name from the
 * application that created the shop. Read under the sending admin's scope (RLS: every admin reads invites, shops
 * and applications). The plan comes from `readOwnerInvitePlan` (C-136: support can't read `plans`).
 */
// admin-scope: the `email:shop-activated` job reads the one invite its producer created, not a listing.
export async function readOwnerInviteForMail(
  scope: AdminScope,
  inviteId: string,
): Promise<OwnerInviteForMail | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({
        id: staffInvites.id,
        shopId: staffInvites.shopId,
        email: staffInvites.email,
        open: sql<boolean>`(${staffInvites.acceptedAt} IS NULL AND ${staffInvites.revokedAt} IS NULL)`,
        shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
        shopCode: shops.shopCode,
        ownerName: sql<string | null>`${applications.payload} ->> 'ownerName'`,
      })
      .from(staffInvites)
      .innerJoin(shops, eq(shops.id, staffInvites.shopId))
      .leftJoin(applications, eq(applications.shopId, staffInvites.shopId))
      .where(and(eq(staffInvites.id, inviteId), eq(staffInvites.role, "owner")))
      .limit(1),
  );
  return row ?? null;
}

/**
 * The plan of the shop an open owner invite belongs to, through the `owner_invite_plan` definer (0057, C-136):
 * admin support re-sends the activation mail but can't read `plans`, and the mail must never guess the plan.
 * Null = not an open owner invite, or the shop has no plan row.
 */
// admin-scope: the activation mail job's one invite, two columns, behind the definer's admin-role wall.
export async function readOwnerInvitePlan(
  scope: AdminScope,
  inviteId: string,
): Promise<{ plan: PlanType; expiresOn: string | null } | null> {
  const rows = await withScope(scope, (db) =>
    db.execute<{ plan_type: PlanType; expires_on: string | null }>(
      sql`SELECT plan_type, expires_on::text AS expires_on FROM public.owner_invite_plan(${inviteId}::uuid)`,
    ),
  );
  const [row] = [...rows];
  return row ? { plan: row.plan_type, expiresOn: row.expires_on } : null;
}

/**
 * Re-issues an open owner invite with a fresh token hash (the 0042 guard allows exactly this: new token, 7 days
 * again, one more send, enrolment forgotten). RLS `staff_invites_admin_reissue`: admin owner/support, or finance
 * for an invite it issued, while the shop has no active owner. Null = closed, gone or not this admin's to re-send.
 */
// admin-scope: an audited re-send of one owner invite (the activation mail job), not a cross-shop read.
export async function reissueOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  inviteId: string,
  tokenHash: string,
): Promise<{ id: string; sendCount: number } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(staffInvites)
        .set({
          tokenHash,
          expiresAt: sql`now() + interval '7 days'`,
          sendCount: sql`${staffInvites.sendCount} + 1`,
          enrolledUserId: null,
          enrolledSessionId: null,
          enrolledAt: null,
        })
        .where(
          and(
            eq(staffInvites.id, inviteId),
            eq(staffInvites.role, "owner"),
            sql`${staffInvites.acceptedAt} IS NULL`,
            sql`${staffInvites.revokedAt} IS NULL`,
          ),
        )
        .returning({ id: staffInvites.id, sendCount: staffInvites.sendCount }),
    tx,
  );
  return row ?? null;
}
