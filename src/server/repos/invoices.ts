import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Currency } from "@/lib/money";
import type { AdminScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  type InvoiceCustomer,
  invoices,
  type InvoiceSupplier,
  invoiceSettings,
  shops,
} from "@/server/db/schema";
import { withScope } from "./_base";
import { LONDON_TODAY } from "./billing";

/**
 * Invoices (P2-09): the gap-free counter, the supplier's invoice details, issue, list, read, and the worker's PDF and
 * mail columns. Migration 0053 holds the walls (append-only money records; the counter). Every function runs in the
 * caller's transaction (`tx`) unless it is the worker's own write. Inserts are raw SQL naming only the granted
 * columns (KI-78: Drizzle names every column).
 */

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
  currency: Currency;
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
                              currency, total_pence, net_pence, vat_pence, vat_rate_bps, supplier, customer, billing_email)
        VALUES (${v.id}, ${v.number}, ${v.seq}, ${v.shopId}, ${v.paymentId}, ${LONDON_TODAY},
                ${v.supplyDate}::date, ${v.description}, ${v.currency}, ${v.totalPence}, ${v.netPence}, ${v.vatPence},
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

export type InvoiceListItem = {
  id: string;
  number: string;
  shopId: string;
  shopName: string;
  issuedOn: string;
  totalPence: number;
  currency: Currency;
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
          currency: invoices.currency,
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
  currency: Currency;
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
        currency: invoices.currency,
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

/**
 * An invoice PDF's one key in the private bucket (the job writes it; downloads follow no other key). Not in pounds: the
 * currency is in the key, and the database takes no other (0165, H1), so a release that draws "£" can't store its file.
 */
export const invoicePdfKey = (row: { id: string; shopId: string; currency: Currency }): string =>
  `invoices/${row.shopId}/${row.id}${pdfKeySuffix(row.currency)}.pdf`;

export const pdfKeySuffix = (currency: Currency): string =>
  currency === "GBP" ? "" : `-${currency}`;

/** IC-5: jobs of a bill not in pounds have their own names, unknown to a release that would print "£" on it. */
export const invoicePdfJob = (currency: Currency): "invoice" | "invoice-intl" =>
  currency === "GBP" ? "invoice" : "invoice-intl";
export const invoiceMailJob = (currency: Currency): "invoice-issued" | "invoice-issued-intl" =>
  currency === "GBP" ? "invoice-issued" : "invoice-issued-intl";
