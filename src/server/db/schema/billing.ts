/**
 * Shop billing (P2-09, PRODUCT §15–16, ARCHITECTURE §4): plans, manual payments, invoices, the gap-free invoice
 * counter and the supplier's invoice details; plus the admins' notes on an application.
 *
 * Migration 0053 holds the walls (design: docs/phases/P2-09-design.md as amended by DECISIONS 2 Dec "P2-09
 * design"):
 *  - payments and invoices are legal records kept 6 years (COMPLIANCE §2.6): append-only, the invoice's legal
 *    columns immutable, for every role (no role early-return); shop FKs ON DELETE RESTRICT; a mistake is corrected
 *    by a credit note (C-133), never an edit;
 *  - invoice numbers come from one counter row moved by +1 inside the issuing transaction: a rollback rolls the
 *    number back (gap-free), the row lock orders concurrent issuers, and a deferred trigger proves the counter's
 *    number has an invoice by commit;
 *  - only the PDF columns of an invoice change after issue, and only by the worker (moz_worker column grant).
 * `recorded_by` / `author_id` / `updated_by` carry no FK (like audit_logs): an erased admin can't be nulled out of
 * an immutable row, and the bare id is pseudonymous.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import type { Currency } from "@/lib/money";
import { LONDON_TZ } from "@/lib/time";
import { id, timestamps, tz } from "./_columns";
import { applications } from "./applications";
import { shops } from "./core";

export const PLAN_TYPES = ["monthly", "lifetime"] as const;
export type PlanType = (typeof PLAN_TYPES)[number];
export const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_KINDS = ["activation", "renewal"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

/** The supplier block printed on an invoice, as snapshotted at issue (never changes afterwards). */
export type InvoiceSupplier = {
  name: string;
  address: string;
  companyNumber: string;
  /** Present only when the platform was VAT-registered at issue. */
  vatNumber?: string;
};
/** The customer block: the shop's legal name and address at issue. */
export type InvoiceCustomer = {
  legalName: string;
  address: string;
  /** IC-5: the shop's tax number at issue, outside the UK only and only when it gave one. */
  taxNumber?: string;
};

/** An admin's note on an application (owner/support/finance; append-only). */
export const applicationNotes = pgTable(
  "application_notes",
  {
    id: id(),
    applicationId: uuid()
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    authorId: uuid().notNull(),
    body: text().notNull(),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    index("application_notes_application_idx").on(t.applicationId, t.createdAt),
    check("application_notes_body_length", sql`char_length(${t.body}) BETWEEN 1 AND 2000`),
  ],
);

/** One plan per shop. Lifetime ⇔ no expiry; renewals move `expires_on` later (monthly only). */
export const plans = pgTable(
  "plans",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "restrict" }),
    type: text().$type<PlanType>().notNull(),
    startsOn: date({ mode: "string" }).notNull(),
    expiresOn: date({ mode: "string" }),
    /**
     * P2-10: the UK day the current expiry was set (activation or the last renewal). Reminders whose day had
     * already passed by then are never sent (a short first period gets only the ones still ahead).
     */
    expirySetOn: date({ mode: "string" })
      .notNull()
      .default(sql.raw(`(now() AT TIME ZONE '${LONDON_TZ}')::date`)),
    ...timestamps(),
  },
  (t) => [
    index("plans_expires_idx").on(t.expiresOn),
    check("plans_type", sql`${t.type} IN ('monthly', 'lifetime')`),
    check("plans_lifetime_no_expiry", sql`(${t.type} = 'lifetime') = (${t.expiresOn} IS NULL)`),
    check(
      "plans_expiry_after_start",
      sql`${t.expiresOn} IS NULL OR ${t.expiresOn} > ${t.startsOn}`,
    ),
  ],
);

/**
 * P2-10 (PRODUCT §15): each renewal reminder the daily plan job sent, once per shop, expiry date and notice
 * (14, 7 or 1 days before). A renewal sets a new expiry, so its reminders start afresh. Worker-only (0056).
 */
export const planReminders = pgTable(
  "plan_reminders",
  {
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    expiresOn: date({ mode: "string" }).notNull(),
    daysBefore: smallint().notNull(),
    sentAt: tz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.expiresOn, t.daysBefore] }),
    check("plan_reminders_days", sql`${t.daysBefore} IN (14, 7, 1)`),
  ],
);

/** A payment recorded by an admin owner/finance (activation or renewal). Append-only. */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "restrict" }),
    kind: text().$type<PaymentKind>().notNull(),
    /** Minor units of `currency` (the `*_pence` names stay; docs/plans/countries.md step E). */
    amountPence: integer().notNull(),
    /** IC-5: the currency of the shop's country, taken by the server; payments_guard (0165) refuses any other. */
    currency: text().$type<Currency>().notNull().default("GBP"),
    method: text().$type<PaymentMethod>().notNull(),
    reference: text(),
    paidOn: date({ mode: "string" }).notNull(),
    periodStart: date({ mode: "string" }).notNull(),
    /** NULL for a lifetime plan. */
    periodEnd: date({ mode: "string" }),
    recordedBy: uuid().notNull(),
    /** A renewal's request id (one per admin dialog): a retry or double submit records it once (CR-H1, 0058). */
    requestId: uuid().unique("payments_request_id_key"),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    index("payments_shop_paid_idx").on(t.shopId, t.paidOn),
    index("payments_created_idx").on(t.createdAt),
    check("payments_kind", sql`${t.kind} IN ('activation', 'renewal')`),
    check("payments_currency", sql`${t.currency} IN ('GBP', 'SAR', 'INR', 'PKR')`),
    // LISTING_PRICE_MAX (lib/money.ts) per currency.
    check(
      "payments_amount",
      sql`${t.amountPence} BETWEEN 1 AND CASE ${t.currency} WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 WHEN 'PKR' THEN 2000000000 ELSE 10000000 END`,
    ),
    check("payments_method", sql`${t.method} IN ('bank_transfer', 'card', 'cash', 'other')`),
    check(
      "payments_reference_length",
      sql`${t.reference} IS NULL OR char_length(${t.reference}) BETWEEN 1 AND 80`,
    ),
    check("payments_period", sql`${t.periodEnd} IS NULL OR ${t.periodEnd} > ${t.periodStart}`),
  ],
);

/** A sequential invoice for one payment. Legal columns immutable; the worker fills the PDF columns. */
export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    number: text().notNull().unique(),
    seq: bigint({ mode: "number" }).notNull().unique(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "restrict" }),
    paymentId: uuid().notNull().unique(),
    issuedOn: date({ mode: "string" }).notNull(),
    supplyDate: date({ mode: "string" }).notNull(),
    description: text().notNull(),
    /** IC-5: its payment's currency (invoices_guard, 0165); credit notes follow their invoice. */
    currency: text().$type<Currency>().notNull().default("GBP"),
    totalPence: integer().notNull(),
    netPence: integer().notNull(),
    vatPence: integer(),
    vatRateBps: integer(),
    supplier: jsonb().$type<InvoiceSupplier>().notNull(),
    customer: jsonb().$type<InvoiceCustomer>().notNull(),
    /** Where the invoice mail goes (the application's email at activation, the shop owner's at renewal; M4). */
    billingEmail: text().notNull(),
    pdfKey: text(),
    pdfReadyAt: tz(),
    emailedAt: tz(),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    index("invoices_shop_issued_idx").on(t.shopId, t.issuedOn),
    foreignKey({
      name: "invoices_payment_fk",
      columns: [t.paymentId],
      foreignColumns: [payments.id],
    }).onDelete("restrict"),
    check("invoices_seq_positive", sql`${t.seq} >= 1`),
    check(
      "invoices_number_shape",
      sql`${t.number} = 'MOZ-' || lpad(${t.seq}::text, greatest(6, length(${t.seq}::text)), '0')`,
    ),
    check("invoices_currency", sql`${t.currency} IN ('GBP', 'SAR', 'INR', 'PKR')`),
    // Outside the UK no UK VAT is charged, so no VAT line can be stored.
    check("invoices_vat_gbp_only", sql`${t.currency} = 'GBP' OR ${t.vatPence} IS NULL`),
    check("invoices_total_positive", sql`${t.totalPence} >= 1`),
    check(
      "invoices_vat_shape",
      sql`(${t.vatPence} IS NULL) = (${t.vatRateBps} IS NULL) AND (${t.vatRateBps} IS NULL OR ${t.vatRateBps} BETWEEN 1 AND 10000)`,
    ),
    check("invoices_sum", sql`${t.netPence} + coalesce(${t.vatPence}, 0) = ${t.totalPence}`),
    check("invoices_description_length", sql`char_length(${t.description}) BETWEEN 1 AND 200`),
    check(
      "invoices_billing_email",
      sql`${t.billingEmail} = lower(${t.billingEmail}) AND char_length(${t.billingEmail}) BETWEEN 3 AND 254`,
    ),
    check("invoices_supplier_shape", sql`jsonb_typeof(${t.supplier}) = 'object'`),
    check("invoices_customer_shape", sql`jsonb_typeof(${t.customer}) = 'object'`),
    check(
      "invoices_pdf_shape",
      sql`(${t.pdfKey} IS NULL) = (${t.pdfReadyAt} IS NULL) AND (${t.emailedAt} IS NULL OR ${t.pdfKey} IS NOT NULL)`,
    ),
  ],
);

/** The single gap-free invoice counter (id = 1). */
export const invoiceCounter = pgTable(
  "invoice_counter",
  {
    id: smallint().primaryKey(),
    last: bigint({ mode: "number" }).notNull(),
  },
  (t) => [
    check("invoice_counter_single", sql`${t.id} = 1`),
    check("invoice_counter_last", sql`${t.last} >= 0`),
  ],
);

/** The supplier's legal invoice details (id = 1): admin owner writes, finance reads, every change audited (H2). */
export const invoiceSettings = pgTable(
  "invoice_settings",
  {
    id: smallint().primaryKey(),
    supplierName: text().notNull(),
    supplierAddress: text().notNull(),
    companyNumber: text().notNull(),
    vatRegistered: boolean().notNull().default(false),
    vatNumber: text(),
    vatRateBps: integer(),
    updatedBy: uuid().notNull(),
    updatedAt: tz().defaultNow().notNull(),
  },
  (t) => [
    check("invoice_settings_single", sql`${t.id} = 1`),
    check("invoice_settings_name", sql`char_length(${t.supplierName}) BETWEEN 1 AND 120`),
    check("invoice_settings_address", sql`char_length(${t.supplierAddress}) BETWEEN 1 AND 400`),
    check("invoice_settings_company", sql`${t.companyNumber} ~ '^[A-Z0-9]{8}$'`),
    check(
      "invoice_settings_vat",
      sql`(${t.vatRegistered} AND ${t.vatNumber} IS NOT NULL AND ${t.vatRateBps} BETWEEN 1 AND 10000) OR (NOT ${t.vatRegistered} AND ${t.vatNumber} IS NULL AND ${t.vatRateBps} IS NULL)`,
    ),
    check(
      "invoice_settings_vat_number",
      sql`${t.vatNumber} IS NULL OR ${t.vatNumber} ~ '^GB[0-9]{9}([0-9]{3})?$'`,
    ),
  ],
);

/**
 * IC-5: the tax number (VAT, GST or NTN) of a shop outside the UK, for its invoices only. Not `shops.vat_number`: that
 * column is on every customer receipt and in the public shop view, and a sole trader's number can be a personal ID.
 * Read and written by the shop's owner and admin owner/finance alone (RLS, 0165); clearing it deletes the row.
 */
export const shopTaxNumbers = pgTable(
  "shop_tax_numbers",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    taxNumber: text().notNull(),
    updatedAt: tz().defaultNow().notNull(),
  },
  (t) => [check("shop_tax_numbers_shape", sql`${t.taxNumber} ~ '^[A-Z0-9-]{5,20}$'`)],
);

/**
 * IC-5: the plan prices outside the UK, one row per currency (0166 creates all three). Everyone may read them (`/join`
 * shows them), the admin owner alone changes them; NULL = no price set. `updated_by` has no read grant: it is an
 * admin's id. It is NULL until the first save.
 */
export const planPrices = pgTable(
  "plan_prices",
  {
    currency: text().$type<Exclude<Currency, "GBP">>().primaryKey(),
    monthlyMinor: integer(),
    lifetimeMinor: integer(),
    updatedBy: uuid(),
    updatedAt: tz().defaultNow().notNull(),
  },
  (t) => [
    check("plan_prices_currency", sql`${t.currency} IN ('SAR', 'INR', 'PKR')`),
    check(
      "plan_prices_monthly",
      sql`${t.monthlyMinor} BETWEEN 1 AND CASE ${t.currency} WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 ELSE 2000000000 END`,
    ),
    check(
      "plan_prices_lifetime",
      sql`${t.lifetimeMinor} BETWEEN 1 AND CASE ${t.currency} WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 ELSE 2000000000 END`,
    ),
  ],
);

export type PlanRow = typeof plans.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceSettingsRow = typeof invoiceSettings.$inferSelect;
