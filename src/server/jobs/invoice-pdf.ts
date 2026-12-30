import "server-only";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { formatDay } from "@/lib/billing";
import { CURRENCIES, type Currency, formatBillAmount, LISTING_PRICE_MAX } from "@/lib/money";
import type { InvoiceCustomer, InvoiceSupplier } from "@/server/db/schema";
import { pdfText } from "./receipt-pdf";

/**
 * The invoice PDF for a shop's plan payment (P2-09, PRODUCT §15–16), rendered in the worker only (pdfkit never
 * reaches the web bundle: ESLint allows its import in the renderer files alone).
 *
 * Built from the invoice row alone, whose legal columns never change after issue (0053 trigger): the supplier and
 * customer blocks are the snapshots taken at issue. Legal fields: supplier name, address and company number;
 * customer legal name and address; the invoice number; the issue and supply dates; the description; the amount.
 * VAT number, rate and VAT amount appear only when the invoice was issued VAT-registered (its VAT columns are
 * set); otherwise the PDF has no VAT line at all. Outside the UK (IC-5: not in pounds) amounts carry the currency's
 * code, there is never a VAT amount or a VAT number of ours, and the footer says why. Standard Helvetica only (no font files, images, links, forms or
 * scripts); the info dictionary is fixed and dated by the issue day, so a retried job writes identical bytes.
 */

export const INVOICE_TITLE = "Invoice";

/** Longest text drawn per field (the snapshots are bounded at issue; this is the renderer's own cap). */
export const MAX = { name: 160, address: 400, line: 300, number: 24, ids: 20 } as const;

const DAY = z.iso.date();

/** An amount in minor units; `withinLimit` holds it to its currency's own limit. */
export const MINOR = z.number().int().min(0);
export const BILL_CURRENCY = z.enum(CURRENCIES);

type BillAmounts = {
  currency: Currency;
  totalPence: number;
  netPence: number;
  vatPence: number | null;
  vatRateBps: number | null;
  supplier: { vatNumber?: string | undefined };
};
/** The rules an invoice and a credit note share: the currency's limit, VAT all or nothing and in pounds only, the sum. */
export function checkBillAmounts(v: BillAmounts, ctx: z.RefinementCtx): void {
  if (v.totalPence > LISTING_PRICE_MAX[v.currency]) {
    ctx.addIssue({ code: "custom", message: "over the currency's limit" });
  }
  const vat = [v.vatPence !== null, v.vatRateBps !== null, v.supplier.vatNumber !== undefined];
  if (vat.some(Boolean) && !vat.every(Boolean)) {
    ctx.addIssue({ code: "custom", message: "VAT columns are all set or all empty" });
  }
  if (v.currency !== "GBP" && vat.some(Boolean)) {
    ctx.addIssue({ code: "custom", message: "UK VAT is charged in pounds only" });
  }
  if (v.netPence + (v.vatPence ?? 0) !== v.totalPence) {
    ctx.addIssue({ code: "custom", message: "net + VAT must equal the total" });
  }
}

/** The row's fields the PDF draws (jsonb snapshots are typed only by the ORM, so they are checked here). */
const INVOICE_DOC = z
  .object({
    number: z.string().regex(/^MOZ-[0-9]{6,}$/),
    issuedOn: DAY,
    supplyDate: DAY,
    description: z.string().min(1).max(500),
    currency: BILL_CURRENCY,
    totalPence: MINOR.min(1),
    netPence: MINOR,
    vatPence: MINOR.nullable(),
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
      taxNumber: z.string().min(1).max(20).optional(),
    }),
  })
  .superRefine(checkBillAmounts);

export type InvoiceDoc = {
  currency: Currency;
  number: string;
  issuedOn: string;
  supplyDate: string;
  description: string;
  totalPence: number;
  netPence: number;
  vatPence: number | null;
  vatRateBps: number | null;
  supplier: InvoiceSupplier;
  customer: InvoiceCustomer;
};

/** The invoice's drawable fields if they are well formed, else null (the job logs the id and stops). */
export function parseInvoiceDoc(row: unknown): InvoiceDoc | null {
  const parsed = INVOICE_DOC.safeParse(row);
  return parsed.success ? (parsed.data as InvoiceDoc) : null;
}

/** 2000 → "20%", 1250 → "12.5%". */
export const vatRateLabel = (bps: number): string =>
  `${(bps / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;

/** VAT-registered at issue: the VAT columns (the parser holds them all set or all empty). */
const registered = (doc: InvoiceDoc): boolean => doc.vatPence !== null && doc.vatRateBps !== null;

/** The supplier block: name, address, company number, then the VAT number when registered. */
export function supplierLines(doc: InvoiceDoc): string[] {
  const lines = [
    pdfText(doc.supplier.name, MAX.name),
    pdfText(doc.supplier.address, MAX.address),
    `Company no. ${pdfText(doc.supplier.companyNumber, MAX.ids)}`,
  ];
  if (registered(doc) && doc.supplier.vatNumber) {
    lines.push(`VAT no. ${pdfText(doc.supplier.vatNumber, MAX.ids)}`);
  }
  return lines.filter(Boolean);
}

/** The customer block: the shop's legal name and address at issue, and abroad its tax number if it gave one. */
export function customerLines(doc: InvoiceDoc): string[] {
  return [
    pdfText(doc.customer.legalName, MAX.name),
    pdfText(doc.customer.address, MAX.address),
    ...(doc.customer.taxNumber ? [`Tax no. ${pdfText(doc.customer.taxNumber, MAX.ids)}`] : []),
  ].filter(Boolean);
}

/** Number and dates (UK format). */
export function detailLines(doc: InvoiceDoc): [string, string][] {
  return [
    ["Invoice no.", pdfText(doc.number, MAX.number)],
    ["Invoice date", formatDay(doc.issuedOn)],
    ["Date of supply", formatDay(doc.supplyDate)],
  ];
}

/** The amount lines: net, VAT (rate) and total when registered; otherwise the amount alone, no VAT line. */
export function amountLines(doc: InvoiceDoc): [string, string][] {
  if (doc.vatPence !== null && doc.vatRateBps !== null) {
    return [
      ["Net amount", formatBillAmount(doc.netPence, doc.currency)],
      [`VAT at ${vatRateLabel(doc.vatRateBps)}`, formatBillAmount(doc.vatPence, doc.currency)],
      ["Total", formatBillAmount(doc.totalPence, doc.currency)],
    ];
  }
  return [["Amount", formatBillAmount(doc.totalPence, doc.currency)]];
}

/** The footer's extra sentence on a bill outside the UK (nothing in pounds: its PDF stays as it was). */
export const noUkVat = (currency: Currency): string =>
  currency === "GBP"
    ? ""
    : " UK VAT not charged: the customer is outside the UK. The customer accounts for any local tax.";

// Brand colours (DESIGN §3 tokens: --ink, --ink-2, --gold-deep, --line).
const INK = "#1a140a";
const INK_2 = "#5b4f3c";
const GOLD_DEEP = "#7c5510";
const LINE = "#e9dcbe";

/**
 * A one-page money document (invoice, credit note): the same layout for both. Every text is already capped and
 * cleaned by the caller (`pdfText`); dates are ISO days.
 */
export type MoneyDocSpec = {
  /** "Invoice", "Credit note". */
  title: string;
  /** The document number, for the info dictionary's title. */
  number: string;
  /** The issue day: dates the info dictionary, so a retried job writes identical bytes. */
  issuedOn: string;
  supplier: string[];
  customer: string[];
  /** Heading of the customer block ("BILL TO"). */
  customerHeading: string;
  details: [string, string][];
  /** Heading of the free-text block ("DESCRIPTION", "REASON"). */
  textHeading: string;
  text: string;
  amounts: [string, string][];
  footer: string;
};

/** Renders one money document to PDF bytes (A4 portrait, one page). */
export async function renderMoneyDocPdf(doc: MoneyDocSpec): Promise<Buffer> {
  const issued = new Date(`${doc.issuedOn}T12:00:00Z`);
  // Every option set explicitly (SECURITY §14). Left out on purpose: userPassword, ownerPassword and
  // permissions (no encryption: the route authorises the download) and subset (no PDF/A claim).
  const pdf = new PDFDocument({
    size: "A4",
    layout: "portrait",
    margin: 56,
    pdfVersion: "1.7",
    compress: true,
    autoFirstPage: true,
    bufferPages: false,
    displayTitle: true,
    lang: "en-GB",
    tagged: false,
    info: {
      Title: `${doc.title} ${doc.number}`,
      Producer: "Moz Rewards",
      Creator: "Moz Rewards",
      CreationDate: issued,
      ModDate: issued,
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
    pdf.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    pdf.on("error", reject);
  });

  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const half = (width - 24) / 2;

  pdf.font("Helvetica-Bold").fontSize(9).fillColor(GOLD_DEEP).text("MOZ REWARDS", { width });
  pdf.moveDown(0.4);
  pdf.font("Helvetica-Bold").fontSize(20).fillColor(INK).text(doc.title, { width });
  pdf.moveDown(0.5);
  pdf
    .moveTo(left, pdf.y)
    .lineTo(left + width, pdf.y)
    .lineWidth(2)
    .strokeColor(GOLD_DEEP)
    .stroke();
  pdf.moveDown(1);

  // Two columns: from (supplier) and to (customer).
  const top = pdf.y;
  const block = (x: number, heading: string, lines: string[]): number => {
    pdf.font("Helvetica-Bold").fontSize(8).fillColor(INK_2).text(heading, x, top, { width: half });
    pdf.moveDown(0.3);
    const [first, ...rest] = lines;
    pdf
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(INK)
      .text(first ?? "", x, pdf.y, { width: half });
    for (const line of rest) {
      pdf.font("Helvetica").fontSize(9).fillColor(INK_2).text(line, x, pdf.y, { width: half });
    }
    return pdf.y;
  };
  const fromBottom = block(left, "FROM", doc.supplier);
  const toBottom = block(left + half + 24, doc.customerHeading, doc.customer);
  pdf.y = Math.max(fromBottom, toBottom) + 24;

  const rows = (lines: [string, string][], strongLast: boolean): void => {
    const labelWidth = 160;
    lines.forEach(([label, value], i) => {
      const y = pdf.y;
      const strong = strongLast && i === lines.length - 1;
      pdf
        .font(strong ? "Helvetica-Bold" : "Helvetica")
        .fontSize(10)
        .fillColor(INK_2)
        .text(label, left, y, { width: labelWidth });
      pdf
        .font("Helvetica-Bold")
        .fontSize(strong ? 12 : 10)
        .fillColor(INK)
        .text(value, left + labelWidth, y, { width: width - labelWidth });
      const bottom = Math.max(pdf.y, y + 14);
      pdf
        .moveTo(left, bottom + 4)
        .lineTo(left + width, bottom + 4)
        .lineWidth(0.5)
        .strokeColor(LINE)
        .stroke();
      pdf.y = bottom + 10;
    });
  };

  rows(doc.details, false);
  pdf.moveDown(1);
  pdf
    .font("Helvetica-Bold")
    .fontSize(8)
    .fillColor(INK_2)
    .text(doc.textHeading, left, pdf.y, { width });
  pdf.moveDown(0.3);
  pdf.font("Helvetica").fontSize(10).fillColor(INK).text(doc.text, left, pdf.y, { width });
  pdf.moveDown(1.2);
  rows(doc.amounts, true);

  pdf.moveDown(1.5);
  pdf.font("Helvetica").fontSize(8).fillColor(INK_2).text(doc.footer, left, pdf.y, { width });

  pdf.end();
  return done;
}

/** Renders one invoice to PDF bytes (A4 portrait, one page). */
export function renderInvoicePdf(doc: InvoiceDoc): Promise<Buffer> {
  return renderMoneyDocPdf({
    title: INVOICE_TITLE,
    number: doc.number,
    issuedOn: doc.issuedOn,
    supplier: supplierLines(doc),
    customer: customerLines(doc),
    customerHeading: "BILL TO",
    details: detailLines(doc),
    textHeading: "DESCRIPTION",
    text: pdfText(doc.description, MAX.line),
    amounts: amountLines(doc),
    footer: `Paid in full. Thank you for your payment.${noUkVat(doc.currency)}`,
  });
}
