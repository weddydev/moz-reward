/**
 * Credit notes (P2-12 step E, C-133; plan docs/phases/P2-12-plan.md §5). An issued invoice never changes (0053):
 * an admin owner/finance corrects a wrong amount or customer with a credit note against it. Migration 0062 holds
 * the walls:
 *  - numbers are gap-free per UK year (`CN-2026-00001`): `credit_note_counter` moves by +1 inside the issuing
 *    transaction (insert 1 the first time in a year) and a deferred trigger proves the year's last number has a
 *    credit note by commit, as `invoice_counter` (0053);
 *  - the insert guard takes a per-invoice advisory lock (moz_app can't lock an invoice row `FOR UPDATE`: it has no
 *    UPDATE on invoices), then re-sums the invoice's credit notes: their total never exceeds the invoice's. It also
 *    requires today (UK), the counter's number, the invoice's shop, VAT rate, customer and supplier snapshots, and
 *    no PDF yet;
 *  - append-only for every role; only the worker fills the PDF columns, once.
 * `issued_by` carries no FK (like audit_logs): an erased admin can't be nulled out of a legal record.
 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { id, tz } from "./_columns";
import { type InvoiceCustomer, invoices, type InvoiceSupplier } from "./billing";
import { shops } from "./core";

export const creditNotes = pgTable(
  "credit_notes",
  {
    id: id(),
    number: text().notNull().unique(),
    /** The UK year of issue; numbers restart at 1 each year. */
    year: smallint().notNull(),
    seq: integer().notNull(),
    invoiceId: uuid().notNull(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "restrict" }),
    issuedOn: date({ mode: "string" }).notNull(),
    /** What is credited, VAT included when the invoice carried VAT. */
    totalPence: integer().notNull(),
    netPence: integer().notNull(),
    vatPence: integer(),
    vatRateBps: integer(),
    reason: text().notNull(),
    supplier: jsonb().$type<InvoiceSupplier>().notNull(),
    customer: jsonb().$type<InvoiceCustomer>().notNull(),
    issuedBy: uuid().notNull(),
    pdfKey: text(),
    pdfReadyAt: tz(),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    unique("credit_notes_year_seq").on(t.year, t.seq),
    index("credit_notes_invoice_idx").on(t.invoiceId),
    index("credit_notes_shop_issued_idx").on(t.shopId, t.issuedOn),
    foreignKey({
      name: "credit_notes_invoice_fk",
      columns: [t.invoiceId],
      foreignColumns: [invoices.id],
    }).onDelete("restrict"),
    check("credit_notes_seq_positive", sql`${t.seq} >= 1`),
    check("credit_notes_year", sql`${t.year} BETWEEN 2026 AND 9999`),
    check(
      "credit_notes_number_shape",
      sql`${t.number} = 'CN-' || ${t.year}::text || '-' || lpad(${t.seq}::text, greatest(5, length(${t.seq}::text)), '0')`,
    ),
    check("credit_notes_year_of_issue", sql`${t.year} = extract(year FROM ${t.issuedOn})`),
    // The highest limit of any currency (a credit note's currency is its invoice's); the guard caps it at the invoice.
    check("credit_notes_total", sql`${t.totalPence} BETWEEN 1 AND 2000000000`),
    check(
      "credit_notes_vat_shape",
      sql`(${t.vatPence} IS NULL) = (${t.vatRateBps} IS NULL) AND (${t.vatRateBps} IS NULL OR ${t.vatRateBps} BETWEEN 1 AND 10000)`,
    ),
    check("credit_notes_sum", sql`${t.netPence} + coalesce(${t.vatPence}, 0) = ${t.totalPence}`),
    check("credit_notes_reason_length", sql`char_length(${t.reason}) BETWEEN 10 AND 500`),
    check("credit_notes_supplier_shape", sql`jsonb_typeof(${t.supplier}) = 'object'`),
    check("credit_notes_customer_shape", sql`jsonb_typeof(${t.customer}) = 'object'`),
    check("credit_notes_pdf_shape", sql`(${t.pdfKey} IS NULL) = (${t.pdfReadyAt} IS NULL)`),
  ],
);

/** One gap-free counter row per UK year. */
export const creditNoteCounter = pgTable(
  "credit_note_counter",
  {
    year: smallint().primaryKey(),
    last: integer().notNull(),
  },
  (t) => [
    check("credit_note_counter_year", sql`${t.year} BETWEEN 2026 AND 9999`),
    check("credit_note_counter_last", sql`${t.last} >= 1`),
  ],
);

export type CreditNoteRow = typeof creditNotes.$inferSelect;
