import "server-only";
import { z } from "zod";
import { formatDay } from "@/lib/billing";
import type { InvoiceCustomer, InvoiceSupplier } from "@/server/db/schema";
import { MAX, money, renderMoneyDocPdf, vatRateLabel } from "./invoice-pdf";
import { pdfText } from "./receipt-pdf";

/**
 * The credit note PDF (P2-12 step E, C-133), rendered in the worker only, on the invoice's layout. Built from the
 * credit note row alone (0062: append-only) plus its invoice's number and date. Legal fields: supplier name, address
 * and company number; customer legal name and address (the invoice's); the credit note's number and issue date; the
 * invoice it credits (number and date); the reason; the amount credited. VAT number, rate and VAT amount appear only
 * when the credited invoice carried VAT (the row's VAT columns are set); otherwise there is no VAT line at all.
 */

export const CREDIT_NOTE_TITLE = "Credit note";

const DAY = z.iso.date();

const CREDIT_NOTE_DOC = z
  .object({
    number: z.string().regex(/^CN-[0-9]{4}-[0-9]{5,}$/),
    issuedOn: DAY,
    invoiceNumber: z.string().regex(/^MOZ-[0-9]{6,}$/),
    invoiceIssuedOn: DAY,
    reason: z.string().min(1).max(600),
    totalPence: z.number().int().min(1).max(10_000_000),
    netPence: z.number().int().min(0).max(10_000_000),
    vatPence: z.number().int().min(0).max(10_000_000).nullable(),
    vatRateBps: z.number().int().min(1).max(10_000).nullable(),
    supplier: z.object({
      name: z.string().min(1).max(200),
      address: z.string().min(1).max(500),
      companyNumber: z.string().min(1).max(20),
      vatNumber: z.string().min(1).max(20).optional(),
    }),
    customer: z.object({
      legalName: z.string().min(1).max(300),
      address: z.string().max(600),
    }),
  })
  .superRefine((v, ctx) => {
    const vat = [v.vatPence !== null, v.vatRateBps !== null, v.supplier.vatNumber !== undefined];
    if (vat.some(Boolean) && !vat.every(Boolean)) {
      ctx.addIssue({ code: "custom", message: "VAT columns are all set or all empty" });
    }
    if (v.netPence + (v.vatPence ?? 0) !== v.totalPence) {
      ctx.addIssue({ code: "custom", message: "net + VAT must equal the total" });
    }
  });

export type CreditNoteDoc = {
  number: string;
  issuedOn: string;
  invoiceNumber: string;
  invoiceIssuedOn: string;
  reason: string;
  totalPence: number;
  netPence: number;
  vatPence: number | null;
  vatRateBps: number | null;
  supplier: InvoiceSupplier;
  customer: InvoiceCustomer;
};

/** The credit note's drawable fields if they are well formed, else null (the job logs the id and stops). */
export function parseCreditNoteDoc(row: unknown): CreditNoteDoc | null {
  const parsed = CREDIT_NOTE_DOC.safeParse(row);
  return parsed.success ? (parsed.data as CreditNoteDoc) : null;
}

const vatCredit = (doc: CreditNoteDoc): boolean => doc.vatPence !== null && doc.vatRateBps !== null;

/** The supplier block: name, address, company number, then the VAT number when the invoice carried VAT. */
export function creditSupplierLines(doc: CreditNoteDoc): string[] {
  const lines = [
    pdfText(doc.supplier.name, MAX.name),
    pdfText(doc.supplier.address, MAX.address),
    `Company no. ${pdfText(doc.supplier.companyNumber, MAX.ids)}`,
  ];
  if (vatCredit(doc) && doc.supplier.vatNumber) {
    lines.push(`VAT no. ${pdfText(doc.supplier.vatNumber, MAX.ids)}`);
  }
  return lines.filter(Boolean);
}

/** The customer block: the invoice's customer (the shop's legal name and address at the invoice's issue). */
export function creditCustomerLines(doc: CreditNoteDoc): string[] {
  return [
    pdfText(doc.customer.legalName, MAX.name),
    pdfText(doc.customer.address, MAX.address),
  ].filter(Boolean);
}

/** Number, date, and the invoice it credits (UK dates). */
export function creditDetailLines(doc: CreditNoteDoc): [string, string][] {
  return [
    ["Credit note no.", pdfText(doc.number, MAX.number)],
    ["Credit note date", formatDay(doc.issuedOn)],
    ["Credits invoice", pdfText(doc.invoiceNumber, MAX.number)],
    ["Invoice date", formatDay(doc.invoiceIssuedOn)],
  ];
}

/** Net, VAT (rate) and total credited when the invoice carried VAT; otherwise the amount alone. */
export function creditAmountLines(doc: CreditNoteDoc): [string, string][] {
  if (doc.vatPence !== null && doc.vatRateBps !== null) {
    return [
      ["Net credited", money(doc.netPence)],
      [`VAT at ${vatRateLabel(doc.vatRateBps)}`, money(doc.vatPence)],
      ["Total credited", money(doc.totalPence)],
    ];
  }
  return [["Amount credited", money(doc.totalPence)]];
}

/** Renders one credit note to PDF bytes (A4 portrait, one page). */
export function renderCreditNotePdf(doc: CreditNoteDoc): Promise<Buffer> {
  return renderMoneyDocPdf({
    title: CREDIT_NOTE_TITLE,
    number: doc.number,
    issuedOn: doc.issuedOn,
    supplier: creditSupplierLines(doc),
    customer: creditCustomerLines(doc),
    customerHeading: "CREDIT TO",
    details: creditDetailLines(doc),
    textHeading: "REASON",
    text: pdfText(doc.reason, MAX.line * 2),
    amounts: creditAmountLines(doc),
    footer: `This credit note reduces the amount due on invoice ${pdfText(doc.invoiceNumber, MAX.number)}.`,
  });
}
