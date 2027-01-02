import { describe, expect, it } from "vitest";
import { vatSplit } from "./billing";
import {
  CREDIT_NOTE_INPUT,
  CREDIT_NOTE_MESSAGES,
  creditLeft,
  creditNoteNumber,
  creditReasonProblem,
  creditSplit,
  overCreditProblem,
} from "./credit-notes";

const INVOICE = "0193b8a0-7c1d-7000-8000-00000000a001";

describe("[P2-12] credit note rules (C-133)", () => {
  it("[P2-12] numbers are CN-<UK year>-<5 digits>, growing past 99999", () => {
    expect(creditNoteNumber(2026, 1)).toBe("CN-2026-00001");
    expect(creditNoteNumber(2027, 42)).toBe("CN-2027-00042");
    expect(creditNoteNumber(2026, 123_456)).toBe("CN-2026-123456");
    expect(() => creditNoteNumber(2026, 0)).toThrow(/sequence/);
    expect(() => creditNoteNumber(2026, 1.5)).toThrow(/sequence/);
    expect(() => creditNoteNumber(2025, 1)).toThrow(/year/);
  });

  it("[P2-12] a reason is 10–500 characters as the database counts them (code points)", () => {
    expect(creditReasonProblem("Wrong amount")).toBeNull();
    expect(creditReasonProblem("x".repeat(10))).toBeNull();
    expect(creditReasonProblem("  short   ")).toBe(CREDIT_NOTE_MESSAGES.reasonShort);
    // 5 emoji are 10 UTF-16 units but 5 characters to Postgres's char_length: too short.
    expect(creditReasonProblem("😀😀😀😀😀")).toBe(CREDIT_NOTE_MESSAGES.reasonShort);
    expect(creditReasonProblem("x".repeat(500))).toBeNull();
    expect(creditReasonProblem("x".repeat(501))).toBe(CREDIT_NOTE_MESSAGES.reasonLong);
  });

  it("[P2-12] what is left to credit, and the over-credit message", () => {
    expect(creditLeft(1900, 0)).toBe(1900);
    expect(creditLeft(1900, 1900)).toBe(0);
    expect(creditLeft(1900, 2000)).toBe(0);
    expect(overCreditProblem(1900, 1900)).toBeNull();
    expect(overCreditProblem(1, 1)).toBeNull();
    expect(overCreditProblem(1901, 1900)).toBe(
      "That is more than is left to credit on this invoice (£19.00).",
    );
    expect(overCreditProblem(1, 0)).toBe(CREDIT_NOTE_MESSAGES.fullyCredited);
  });

  it("[P2-12] a VAT invoice is credited at its own rate; a non-VAT one has no VAT line", () => {
    expect(creditSplit(1900, null)).toEqual({ netPence: 1900, vatPence: null, vatRateBps: null });
    const vat = creditSplit(1900, 2000);
    expect(vat).toEqual({ ...vatSplit(1900, 2000), vatRateBps: 2000 });
    expect(vat.netPence + (vat.vatPence ?? 0)).toBe(1900);
    for (const total of [1, 7, 99, 1234, 10_000_000]) {
      const s = creditSplit(total, 1250);
      expect(s.netPence + (s.vatPence ?? 0)).toBe(total);
    }
  });

  it("[P2-12] the input: a uuid, whole pence within the limits, a trimmed reason; nothing else", () => {
    const ok = CREDIT_NOTE_INPUT.parse({
      invoiceId: INVOICE.toUpperCase(),
      amountPence: 500,
      reason: "  Charged the wrong month  ",
    });
    expect(ok).toEqual({
      invoiceId: INVOICE,
      amountPence: 500,
      shownCurrency: "GBP",
      reason: "Charged the wrong month",
    });
    const bad = (v: Record<string, unknown>): boolean =>
      !CREDIT_NOTE_INPUT.safeParse({
        invoiceId: INVOICE,
        amountPence: 500,
        reason: "Charged the wrong month",
        ...v,
      }).success;
    expect(bad({ invoiceId: "nope" })).toBe(true);
    expect(bad({ amountPence: 0 })).toBe(true);
    expect(bad({ amountPence: 10.5 })).toBe(true);
    expect(bad({ amountPence: 10_000_001 })).toBe(true);
    expect(bad({ reason: "too short" })).toBe(true);
    expect(bad({ shopId: INVOICE })).toBe(true);
  });

  it("[IC-5] the amount limit and the messages follow the invoice's currency", () => {
    const amount = (amountPence: number, shownCurrency?: string) =>
      CREDIT_NOTE_INPUT.safeParse({
        invoiceId: INVOICE,
        amountPence,
        reason: "Charged the wrong month",
        ...(shownCurrency ? { shownCurrency } : {}),
      });
    expect(amount(20_000_000, "INR").success).toBe(true); // ₹200,000
    expect(amount(1_000_000_000, "INR").success).toBe(true); // the currency's own limit
    expect(amount(1_000_000_001, "INR").success).toBe(false);
    expect(amount(10_000_000).success).toBe(true);
    expect(amount(10_000_001).error?.issues[0]?.path).toEqual(["amountPence"]);
    expect(amount(10_000_001).error?.issues.map((i) => i.message)).toEqual([
      "Enter an amount between £0.01 and the invoice's total.",
    ]);
    expect(amount(50_000_001, "SAR").error?.issues.map((i) => i.message)).toEqual([
      "Enter an amount between SAR\u00a00.01 and the invoice's total.",
    ]);
    expect(overCreditProblem(300, 200, "INR")).toBe(
      "That is more than is left to credit on this invoice (₹2.00).",
    );
  });
});
