import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  creditAmountLines,
  creditCustomerLines,
  creditDetailLines,
  type CreditNoteDoc,
  creditSupplierLines,
  parseCreditNoteDoc,
  renderCreditNotePdf,
} from "./credit-note-pdf";
import { pdfContent, pdfPageText } from "../../../tests/support/pdf-render";

const plain = (over: Partial<CreditNoteDoc> = {}): CreditNoteDoc => ({
  number: "CN-2026-00007",
  issuedOn: "2026-12-09",
  invoiceNumber: "MOZ-000042",
  invoiceIssuedOn: "2026-12-07",
  reason: "Charged for the wrong month",
  currency: "GBP",
  totalPence: 1000,
  netPence: 1000,
  vatPence: null,
  vatRateBps: null,
  supplier: {
    name: "Moz Rewards Ltd",
    address: "2 Market Street, London, E1 6AN",
    companyNumber: "12345678",
  },
  customer: { legalName: "The Copper Kettle Ltd", address: "1 High Street, Camden, NW1 7JR" },
  ...over,
});

const vat = (): CreditNoteDoc =>
  plain({
    totalPence: 1200,
    netPence: 1000,
    vatPence: 200,
    vatRateBps: 2000,
    supplier: { ...plain().supplier, vatNumber: "GB123456789" },
  });

describe("[P2-12] credit note PDF (C-133)", () => {
  it("[P2-12] names the credit note, its date and the invoice it credits (UK dates)", () => {
    expect(creditDetailLines(plain())).toEqual([
      ["Credit note no.", "CN-2026-00007"],
      ["Credit note date", "9 Dec 2026"],
      ["Credits invoice", "MOZ-000042"],
      ["Invoice date", "7 Dec 2026"],
    ]);
    expect(creditSupplierLines(plain())).toEqual([
      "Moz Rewards Ltd",
      "2 Market Street, London, E1 6AN",
      "Company no. 12345678",
    ]);
    expect(creditCustomerLines(plain())).toEqual([
      "The Copper Kettle Ltd",
      "1 High Street, Camden, NW1 7JR",
    ]);
  });

  it("[P2-12] without VAT: the amount alone; with VAT: VAT number, net, VAT at the rate, total", () => {
    expect(creditAmountLines(plain())).toEqual([["Amount credited", "£10.00"]]);
    expect(creditAmountLines(vat())).toEqual([
      ["Net credited", "£10.00"],
      ["VAT at 20%", "£2.00"],
      ["Total credited", "£12.00"],
    ]);
    expect(creditSupplierLines(vat())).toContain("VAT no. GB123456789");
  });

  it("[P2-12] refuses malformed rows: half-set VAT, sums that don't add up, bad numbers", () => {
    expect(parseCreditNoteDoc(plain())).not.toBeNull();
    expect(parseCreditNoteDoc({ ...plain(), vatPence: 200 })).toBeNull();
    expect(parseCreditNoteDoc({ ...vat(), netPence: 999 })).toBeNull();
    expect(parseCreditNoteDoc({ ...plain(), number: "MOZ-000001" })).toBeNull();
    expect(parseCreditNoteDoc({ ...plain(), invoiceNumber: "CN-2026-00001" })).toBeNull();
  });

  it("[P2-12] the PDF carries every legal field and no VAT text when the invoice had none; same bytes on a retry", async () => {
    const pdf = await renderCreditNotePdf(plain());
    const text = await pdfPageText(pdf);
    for (const f of [
      "Credit note",
      "CN-2026-00007",
      "MOZ-000042",
      "Moz Rewards Ltd",
      "Company no. 12345678",
      "The Copper Kettle Ltd",
      "Charged for the wrong month",
      "Amount credited",
      "£10.00",
    ]) {
      expect(text).toContain(f);
    }
    expect(text).not.toMatch(/VAT/);
    expect((await renderCreditNotePdf(plain())).equals(pdf)).toBe(true);
  });
});

const contentHash = (pdf: Buffer): string =>
  createHash("sha256").update(pdfContent(pdf)).digest("hex");

describe("[IC-5] credit note PDF in the invoice's currency", () => {
  it("[IC-5] a UK credit note is drawn exactly as before IC-5, with and without VAT", async () => {
    // Taken from the renderer of the release before IC-5.
    expect(contentHash(await renderCreditNotePdf(plain()))).toBe(
      "be2f22fabb62ee5b193b4b35eb99c96a9f8deb4fd419575c5308999ee8bd4e79",
    );
    expect(contentHash(await renderCreditNotePdf(vat()))).toBe(
      "1cc44b7dd4ab30f7496ec9962598d92cf14e12de2048fff74dea8271ad3e2f7b",
    );
  });

  it("[IC-5] M3: ₹200,000 is credited as INR 200,000.00, without a pound sign or a VAT line", async () => {
    const doc = plain({ currency: "INR", totalPence: 20_000_000, netPence: 20_000_000 });
    expect(parseCreditNoteDoc(doc)).not.toBeNull();
    const text = await pdfPageText(await renderCreditNotePdf(doc));
    expect(text).toContain("INR 200,000.00");
    expect(text).not.toMatch(/£|₹|VAT no\.|VAT at/);
  });

  it("[IC-5] the invoice's tax number of the shop stands in the customer block", async () => {
    const customer = { ...plain().customer, taxNumber: "300-123456789" };
    const doc = parseCreditNoteDoc(plain({ currency: "SAR", customer }));
    if (!doc) throw new Error("refused");
    expect(creditCustomerLines(doc)).toEqual([
      "The Copper Kettle Ltd",
      "1 High Street, Camden, NW1 7JR",
      "Tax no. 300-123456789",
    ]);
    expect(await pdfPageText(await renderCreditNotePdf(doc))).toContain("Tax no. 300-123456789");
    expect(creditCustomerLines(plain({ currency: "SAR" }))).toHaveLength(2);
  });

  it("[IC-5] the limit is the currency's own; VAT outside the UK or no currency is malformed", () => {
    const amount = (n: number) => ({ totalPence: n, netPence: n });
    expect(parseCreditNoteDoc(plain(amount(10_000_001)))).toBeNull();
    expect(parseCreditNoteDoc(plain({ currency: "SAR", ...amount(50_000_001) }))).toBeNull();
    expect(parseCreditNoteDoc({ ...vat(), currency: "INR" })).toBeNull();
    expect(parseCreditNoteDoc({ ...plain(), currency: undefined })).toBeNull();
  });
});
