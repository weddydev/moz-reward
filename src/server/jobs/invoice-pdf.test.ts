import { describe, expect, it } from "vitest";
import {
  amountLines,
  customerLines,
  detailLines,
  type InvoiceDoc,
  parseInvoiceDoc,
  renderInvoicePdf,
  supplierLines,
  vatRateLabel,
} from "./invoice-pdf";
import { pdfPageText } from "../../../tests/support/pdf-render";

const notRegistered = (over: Partial<InvoiceDoc> = {}): InvoiceDoc => ({
  number: "MOZ-000042",
  issuedOn: "2026-12-07",
  supplyDate: "2026-12-05",
  description: "Moz Rewards monthly plan, 7 Dec 2026 to 7 Jan 2027",
  totalPence: 2999,
  netPence: 2999,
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

const registered = (): InvoiceDoc =>
  notRegistered({
    netPence: 2499,
    vatPence: 500,
    vatRateBps: 2000,
    supplier: {
      name: "Moz Rewards Ltd",
      address: "2 Market Street, London, E1 6AN",
      companyNumber: "12345678",
      vatNumber: "GB123456789",
    },
  });

describe("[P2-09] invoice PDF lines", () => {
  it("[P2-09] lists the supplier, customer, number and UK dates", () => {
    const doc = notRegistered();
    expect(supplierLines(doc)).toEqual([
      "Moz Rewards Ltd",
      "2 Market Street, London, E1 6AN",
      "Company no. 12345678",
    ]);
    expect(customerLines(doc)).toEqual(["The Copper Kettle Ltd", "1 High Street, Camden, NW1 7JR"]);
    expect(detailLines(doc)).toEqual([
      ["Invoice no.", "MOZ-000042"],
      ["Invoice date", "7 Dec 2026"],
      ["Date of supply", "5 Dec 2026"],
    ]);
  });

  it("[P2-09] not VAT-registered: the amount alone, no VAT line anywhere", () => {
    expect(amountLines(notRegistered())).toEqual([["Amount", "£29.99"]]);
    expect(supplierLines(notRegistered()).join(" ")).not.toMatch(/VAT/);
  });

  it("[P2-09] VAT-registered: VAT number, net, VAT at the rate and the total", () => {
    expect(supplierLines(registered())).toContain("VAT no. GB123456789");
    expect(amountLines(registered())).toEqual([
      ["Net amount", "£24.99"],
      ["VAT at 20%", "£5.00"],
      ["Total", "£29.99"],
    ]);
    expect(vatRateLabel(1250)).toBe("12.5%");
    expect(vatRateLabel(500)).toBe("5%");
  });

  it("[P2-09] refuses malformed rows: half-set VAT, sums that don't add up, bad numbers", () => {
    expect(parseInvoiceDoc(notRegistered())).not.toBeNull();
    expect(parseInvoiceDoc(registered())).not.toBeNull();
    expect(parseInvoiceDoc({ ...registered(), vatRateBps: null })).toBeNull();
    expect(parseInvoiceDoc({ ...notRegistered(), vatPence: 0, vatRateBps: 2000 })).toBeNull();
    expect(parseInvoiceDoc({ ...notRegistered(), netPence: 2000 })).toBeNull();
    expect(parseInvoiceDoc({ ...notRegistered(), number: "42" })).toBeNull();
    expect(parseInvoiceDoc({ ...notRegistered(), supplier: { name: "X" } })).toBeNull();
  });
});

describe("[P2-09] invoice PDF text (parsed from the rendered file)", () => {
  it("[P2-09] a not-registered invoice carries every legal field and no VAT text", async () => {
    const text = await pdfPageText(await renderInvoicePdf(notRegistered()));
    for (const field of [
      "Invoice",
      "Moz Rewards Ltd",
      "2 Market Street, London, E1 6AN",
      "Company no. 12345678",
      "The Copper Kettle Ltd",
      "1 High Street, Camden, NW1 7JR",
      "MOZ-000042",
      "7 Dec 2026",
      "5 Dec 2026",
      "Moz Rewards monthly plan, 7 Dec 2026 to 7 Jan 2027",
      "£29.99",
    ]) {
      expect(text).toContain(field);
    }
    expect(text).not.toMatch(/VAT/i);
  });

  it("[P5-14] a name with < and > is drawn as typed: a PDF page has no markup to break", async () => {
    const legalName = '<b>Ana</b> <a href="/x">& Co</a>';
    const pdf = await renderInvoicePdf(
      notRegistered({ customer: { legalName, address: "1 <i>High</i> Street" } }),
    );
    const text = await pdfPageText(pdf);
    expect(text).toContain(legalName);
    expect(text).toContain("1 <i>High</i> Street");
    for (const name of ["/Annot", "/URI", "/JavaScript"]) {
      expect(pdf.toString("latin1"), name).not.toContain(name);
    }
  });

  it("[P2-09] a VAT-registered invoice adds the VAT number, rate and amounts", async () => {
    const text = await pdfPageText(await renderInvoicePdf(registered()));
    for (const field of [
      "Company no. 12345678",
      "VAT no. GB123456789",
      "Net amount",
      "£24.99",
      "VAT at 20%",
      "£5.00",
      "Total",
      "£29.99",
    ]) {
      expect(text).toContain(field);
    }
  });

  it("[P2-09] renders the same bytes every time (a retried job overwrites with identical content)", async () => {
    const [a, b] = await Promise.all([
      renderInvoicePdf(registered()),
      renderInvoicePdf(registered()),
    ]);
    expect(a.equals(b)).toBe(true);
  });
});
