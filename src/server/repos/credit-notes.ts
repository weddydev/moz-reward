import "server-only";
import { desc, eq, sql } from "drizzle-orm";
import type { Currency } from "@/lib/money";
import { LONDON_TZ } from "@/lib/time";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  creditNotes,
  type CreditNoteRow,
  type InvoiceCustomer,
  invoices,
  type InvoiceSupplier,
  shops,
} from "@/server/db/schema";
import { withScope } from "./_base";
import { pdfKeySuffix } from "./invoices";

/**
 * Credit notes (P2-12 step E, C-133). Migration 0062 holds the walls (owner/finance only, append-only, the
 * per-year gap-free counter, the per-invoice cap under an advisory lock). Every write runs in the caller's
 * transaction; the service decides, audits and writes the outbox there. Inserts are raw SQL naming only the
 * granted columns (KI-78: Drizzle names every column).
 */

const LONDON_TODAY = sql`(now() AT TIME ZONE ${LONDON_TZ})::date`;

/**
 * Queues this transaction behind any other issuer of a credit note on the same invoice (the 0062 insert guard
 * takes the same lock again; advisory locks are re-entrant). Taken first, so the sum read next is final.
 */
// admin-scope: a lock on one named invoice's credit notes inside the issuing transaction; reads no rows.
export async function lockInvoiceCredits(
  scope: AdminScope,
  tx: Transaction,
  invoiceId: string,
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended('credit_notes:' || ${invoiceId}::uuid::text, 0))`,
      ),
    tx,
  );
}

export type InvoiceForCredit = {
  id: string;
  number: string;
  shopId: string;
  totalPence: number;
  currency: Currency;
  vatRateBps: number | null;
  supplier: InvoiceSupplier;
  customer: InvoiceCustomer;
  creditedPence: number;
};

/**
 * The invoice a credit note is issued against, with what its credit notes already add up to (RLS: admin
 * owner/finance). admin-scope: one invoice by id for an audited credit note, never a listing.
 */
export async function readInvoiceForCredit(
  scope: AdminScope,
  tx: Transaction,
  invoiceId: string,
): Promise<InvoiceForCredit | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: invoices.id,
          number: invoices.number,
          shopId: invoices.shopId,
          totalPence: invoices.totalPence,
          currency: invoices.currency,
          vatRateBps: invoices.vatRateBps,
          supplier: invoices.supplier,
          customer: invoices.customer,
          // Qualified by hand: inside a one-table select Drizzle renders a column bare, which here would bind to c.id.
          creditedPence: sql<string>`(SELECT coalesce(sum(c.total_pence), 0) FROM credit_notes c
                                      WHERE c.invoice_id = "invoices"."id")`,
        })
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .limit(1),
    tx,
  );
  return row ? { ...row, creditedPence: Number(row.creditedPence) } : null;
}

// admin-scope: the platform's one counter row for this year (owner/finance), not a shop read.
/** Moves this UK year's counter on by one (1 the first time that year) and returns the year and the number. */
export async function takeCreditNoteSeq(
  scope: AdminScope,
  tx: Transaction,
): Promise<{ year: number; seq: number }> {
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ year: string | number; last: string | number }>(sql`
        INSERT INTO credit_note_counter (year, last)
        VALUES (extract(year FROM ${LONDON_TODAY})::smallint, 1)
        ON CONFLICT (year) DO UPDATE SET last = credit_note_counter.last + 1
        RETURNING year, last`),
    tx,
  );
  const year = Number(rows[0]?.year);
  const seq = Number(rows[0]?.last);
  if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(year))
    throw new Error("credit note counter returned no number");
  return { year, seq };
}

export type NewCreditNote = {
  id: string;
  number: string;
  year: number;
  seq: number;
  invoiceId: string;
  shopId: string;
  totalPence: number;
  netPence: number;
  vatPence: number | null;
  vatRateBps: number | null;
  reason: string;
  supplier: InvoiceSupplier;
  customer: InvoiceCustomer;
  issuedBy: string;
};

// admin-scope: an insert of one credit note against one named invoice, inside the audited issue.
export async function insertCreditNote(
  scope: AdminScope,
  tx: Transaction,
  v: NewCreditNote,
): Promise<string> {
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ issued_on: string }>(sql`
        INSERT INTO credit_notes (id, number, year, seq, invoice_id, shop_id, issued_on, total_pence, net_pence,
                                  vat_pence, vat_rate_bps, reason, supplier, customer, issued_by)
        VALUES (${v.id}, ${v.number}, ${v.year}, ${v.seq}, ${v.invoiceId}, ${v.shopId}, ${LONDON_TODAY},
                ${v.totalPence}, ${v.netPence}, ${v.vatPence}, ${v.vatRateBps}, ${v.reason},
                ${JSON.stringify(v.supplier)}::jsonb, ${JSON.stringify(v.customer)}::jsonb, ${v.issuedBy})
        RETURNING issued_on::text`),
    tx,
  );
  const issuedOn = rows[0]?.issued_on;
  if (!issuedOn) throw new Error("credit note insert returned no row");
  return issuedOn;
}

export type CreditNoteListItem = {
  id: string;
  number: string;
  invoiceId: string;
  invoiceNumber: string;
  shopId: string;
  shopName: string;
  issuedOn: string;
  totalPence: number;
  /** Its invoice's (a credit note has none of its own). */
  currency: Currency;
  pdfReady: boolean;
};

/**
 * Newest credit notes, optionally one invoice's (RLS: admin owner/finance). admin-scope: finance list inside the
 * caller's audited adminRead.
 */
export async function listCreditNotes(
  scope: AdminScope,
  tx: Transaction,
  q: { invoiceId: string | null; limit: number },
): Promise<CreditNoteListItem[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: creditNotes.id,
          number: creditNotes.number,
          invoiceId: creditNotes.invoiceId,
          invoiceNumber: invoices.number,
          shopId: creditNotes.shopId,
          shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          issuedOn: creditNotes.issuedOn,
          totalPence: creditNotes.totalPence,
          currency: invoices.currency,
          pdfReady: sql<boolean>`${creditNotes.pdfKey} IS NOT NULL`,
        })
        .from(creditNotes)
        .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
        .innerJoin(shops, eq(shops.id, creditNotes.shopId))
        .where(q.invoiceId ? eq(creditNotes.invoiceId, q.invoiceId) : undefined)
        .orderBy(desc(creditNotes.createdAt), desc(creditNotes.id))
        .limit(q.limit),
    tx,
  );
}

export type CreditNoteRecord = CreditNoteRow & {
  invoiceNumber: string;
  invoiceIssuedOn: string;
  /** The invoice's currency. */
  currency: Currency;
};

/**
 * One credit note with the number and date of the invoice it credits (both printed on the PDF). RLS: admin
 * owner/finance only. admin-scope: one credit note by id for a download or its PDF job, never a listing.
 */
export async function readCreditNote(
  scope: AdminScope,
  creditNoteId: string,
  tx?: Transaction,
): Promise<CreditNoteRecord | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          note: creditNotes,
          invoiceNumber: invoices.number,
          invoiceIssuedOn: invoices.issuedOn,
          currency: invoices.currency,
        })
        .from(creditNotes)
        .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
        .where(eq(creditNotes.id, creditNoteId))
        .limit(1),
    tx,
  );
  return row
    ? {
        ...row.note,
        invoiceNumber: row.invoiceNumber,
        invoiceIssuedOn: row.invoiceIssuedOn,
        currency: row.currency,
      }
    : null;
}

/** The worker's PDF columns (moz_worker: UPDATE(pdf_key, pdf_ready_at) only; 0062 lets them be set once). */
export async function recordCreditNotePdf(
  scope: SystemScope,
  creditNoteId: string,
  key: string,
): Promise<void> {
  await withScope(scope, (db) =>
    db
      .update(creditNotes)
      .set({ pdfKey: key, pdfReadyAt: sql`coalesce(${creditNotes.pdfReadyAt}, now())` })
      .where(eq(creditNotes.id, creditNoteId)),
  );
}

/**
 * A credit note PDF's one key in the private bucket (the shop archive never lists `credit-notes/`), with its invoice's
 * currency when that isn't pounds (as `invoicePdfKey`).
 */
export const creditNotePdfKey = (row: { id: string; shopId: string; currency: Currency }): string =>
  `credit-notes/${row.shopId}/${row.id}${pdfKeySuffix(row.currency)}.pdf`;

/** As `invoicePdfJob`. */
export const creditNotePdfJob = (currency: Currency): "credit-note" | "credit-note-intl" =>
  currency === "GBP" ? "credit-note" : "credit-note-intl";
