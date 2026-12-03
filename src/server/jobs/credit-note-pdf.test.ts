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
import { pdfPageText } from "../../../tests/support/pdf-render";

const plain = (over: Partial<CreditNoteDoc> = {}): CreditNoteDoc => ({
  number: "CN-2026-00007",
  issuedOn: "2026-12-09",
  invoiceNumber: "MOZ-000042",
  invoiceIssuedOn: "2026-12-07",
  reason: "Charged for the wrong month",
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
