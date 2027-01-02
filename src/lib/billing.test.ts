import { describe, expect, it } from "vitest";
import {
  ACTIVATION_INPUT,
  TAX_NUMBER,
  activationDatesProblem,
  addMonthsClamped,
  formatDay,
  INVOICE_SETTINGS_INPUT,
  invoiceNumber,
  paidOnProblem,
  PAYMENT_INPUT,
  planDescription,
  renewedExpiry,
  shopSlug,
  shownCurrencyProblem,
  vatSplit,
} from "./billing";
import { CURRENCIES, LISTING_PRICE_MAX } from "./money";

describe("[P2-09] billing rules", () => {
  it("[P2-09] VAT split: the recorded amount is the total; net rounds, VAT is the rest", () => {
    expect(vatSplit(1900, 2000)).toEqual({ netPence: 1583, vatPence: 317 });
    expect(vatSplit(29900, 2000)).toEqual({ netPence: 24917, vatPence: 4983 });
    expect(vatSplit(1, 2000)).toEqual({ netPence: 1, vatPence: 0 });
    expect(vatSplit(1200, 500)).toEqual({ netPence: 1143, vatPence: 57 });
    for (const total of [1, 7, 99, 1900, 10_000_000]) {
      const { netPence, vatPence } = vatSplit(total, 2000);
      expect(netPence + vatPence).toBe(total);
      expect(vatPence).toBeGreaterThanOrEqual(0);
    }
  });

  it("[P2-09] invoice numbers: MOZ- and at least 6 digits, never truncated past 999999", () => {
    expect(invoiceNumber(1)).toBe("MOZ-000001");
    expect(invoiceNumber(999_999)).toBe("MOZ-999999");
    expect(invoiceNumber(1_000_000)).toBe("MOZ-1000000");
    expect(() => invoiceNumber(0)).toThrow("bad sequence 0");
    expect(() => invoiceNumber(1.5)).toThrow("bad sequence 1.5");
  });

  it("[P5-14] an incomplete or impossible day is refused by name, never printed or counted from", () => {
    for (const bad of ["2026-12", "2026-00-10", "2026-12-00", "0000-12-10", "soon"]) {
      expect(() => formatDay(bad), bad).toThrow(`not a date ${bad}`);
      expect(() => addMonthsClamped(bad, 1), bad).toThrow(`not a date ${bad}`);
    }
  });

  it("[P2-09] renewal: calendar months from the later of today and the old expiry, day clamped", () => {
    // Still running: extends from the old expiry.
    expect(renewedExpiry("2027-01-31", 1, "2027-01-10")).toBe("2027-02-28");
    expect(renewedExpiry("2028-01-31", 1, "2028-01-10")).toBe("2028-02-29");
    // Expired (grace/restricted): from today.
    expect(renewedExpiry("2026-11-01", 1, "2026-12-03")).toBe("2027-01-03");
    expect(renewedExpiry("2026-12-03", 12, "2026-12-03")).toBe("2027-12-03");
    expect(addMonthsClamped("2026-08-31", 6)).toBe("2027-02-28");
  });

  it("[P2-09] activation dates: start within 30 days either side; monthly expiry after start, at most 13 months; lifetime none", () => {
    const today = "2026-12-03";
    expect(activationDatesProblem("monthly", "2026-12-03", "2027-01-03", today)).toBeNull();
    expect(activationDatesProblem("lifetime", "2026-12-03", null, today)).toBeNull();
    expect(activationDatesProblem("monthly", "2027-01-02", "2027-02-02", today)).toBeNull();
    expect(activationDatesProblem("monthly", "2027-01-04", "2027-02-04", today)).toMatch(/30 days/);
    expect(activationDatesProblem("monthly", "2026-11-02", "2026-12-02", today)).toMatch(/30 days/);
    expect(activationDatesProblem("monthly", "2026-12-03", "2026-12-03", today)).toMatch(/after/);
    expect(activationDatesProblem("monthly", "2026-12-03", "2028-01-04", today)).toMatch(
      /13 months/,
    );
    expect(activationDatesProblem("monthly", "2026-12-03", "2028-01-03", today)).toBeNull();
    expect(activationDatesProblem("monthly", "2026-12-03", null, today)).toMatch(/expiry/);
    expect(activationDatesProblem("lifetime", "2026-12-03", "2027-12-03", today)).toMatch(
      /lifetime/i,
    );
  });

  it("[P2-09] a paid date is today or within the last year, never in the future", () => {
    const today = "2026-12-03";
    expect(paidOnProblem("2026-12-03", today)).toBeNull();
    expect(paidOnProblem("2025-12-03", today)).toBeNull();
    expect(paidOnProblem("2025-12-02", today)).toMatch(/year/);
    expect(paidOnProblem("2026-12-04", today)).toMatch(/future/);
  });

  it("[P2-09] invoice description names the plan and its period", () => {
    expect(planDescription("monthly", "2026-12-03", "2027-01-03")).toBe(
      "Moz Rewards monthly plan, 3 Dec 2026 to 3 Jan 2027",
    );
    expect(planDescription("lifetime", "2026-12-03", null)).toBe(
      "Moz Rewards lifetime plan, from 3 Dec 2026",
    );
    // A lifetime plan has no end, so its invoice never names one.
    expect(planDescription("lifetime", "2026-12-03", "2027-12-03")).toBe(
      "Moz Rewards lifetime plan, from 3 Dec 2026",
    );
  });
});

describe("[P5-14] invoice settings VAT number (C-231)", () => {
  const save = (vatNumber: string | null, over: Record<string, unknown> = {}) =>
    INVOICE_SETTINGS_INPUT.safeParse({
      supplierName: "Moz Ltd",
      supplierAddress: "1 High Street",
      companyNumber: "12345678",
      vatRegistered: true,
      vatNumber,
      vatRateBps: 2000,
      ...over,
    });
  const problems = (r: ReturnType<typeof save>) =>
    r.error?.issues.map((i) => [i.path.join("."), i.message]);
  const NUMBER_PROBLEM = ["vatNumber", "Enter a UK VAT number, like GB123456789."];

  it("[P5-14] takes a spaced, lower-case number; an outsized one gets the usual message", () => {
    expect(save(" gb 123 4567 89 012 ").data?.vatNumber).toBe("GB123456789012");
    expect(save("GB1".repeat(2000)).error?.issues.map((i) => i.message)).toEqual([
      "Enter a UK VAT number, like GB123456789.",
    ]);
  });

  it("[P5-14] is GB and 9 or 12 digits, nothing before or after", () => {
    expect(save("GB123456789").data?.vatNumber).toBe("GB123456789");
    for (const bad of ["XGB123456789", "GB1234567890", "GB12345678", "GB123456789X", "123456789"])
      expect(problems(save(bad)), bad).toEqual([NUMBER_PROBLEM]);
  });

  it("[P5-14] registered for VAT: the number and the rate are both needed, each named at its field", () => {
    expect(problems(save(null))).toEqual([NUMBER_PROBLEM]);
    expect(problems(save("GB123456789", { vatRateBps: null }))).toEqual([
      ["vatRateBps", "Enter the VAT rate."],
    ]);
    expect(problems(save("", { vatRateBps: null }))).toEqual([
      NUMBER_PROBLEM,
      ["vatRateBps", "Enter the VAT rate."],
    ]);
  });

  it("[P5-14] not registered: a number or rate left in the form is dropped, so no invoice charges VAT", () => {
    for (const left of ["GB123456789", "half a num", null]) {
      expect(save(left, { vatRegistered: false }).data).toEqual({
        supplierName: "Moz Ltd",
        supplierAddress: "1 High Street",
        companyNumber: "12345678",
        vatRegistered: false,
        vatNumber: null,
        vatRateBps: null,
      });
    }
  });
});

describe("[P2-09] new shop slug", () => {
  it("[P2-09] kebab-cases the name (accents, ampersands, symbols) and ends with the lower-case shop code", () => {
    expect(shopSlug("Brew & Bloom Café", "K7P2QX")).toBe("brew-and-bloom-cafe-k7p2qx");
    expect(shopSlug("  Ömer's   Kebabs!! ", "AB12CD")).toBe("omer-s-kebabs-ab12cd");
    expect(shopSlug("★★★", "AB12CD")).toBe("shop-ab12cd");
    const long = shopSlug("a".repeat(30) + " " + "b".repeat(30), "AB12CD");
    expect(long.length).toBeLessThanOrEqual(48 + 7);
    expect(long).not.toMatch(/--|^-/);
    // Cut right after a word: no hyphen is left before the code's own.
    expect(shopSlug(`${"a".repeat(47)} bakery`, "AB12CD")).toBe(`${"a".repeat(47)}-ab12cd`);
  });
});

describe("[IC-5] a shop's tax number", () => {
  const MESSAGE = "Enter a tax number of 5 to 20 letters, digits or hyphens.";

  it("[IC-5] is stored upper-case without spaces; an empty field is none", () => {
    expect(TAX_NUMBER.parse(" 27aapfu 0939f1zv ")).toBe("27AAPFU0939F1ZV");
    expect(TAX_NUMBER.parse("1234567-8")).toBe("1234567-8");
    expect(TAX_NUMBER.parse("  ")).toBeNull();
  });

  it("[IC-5] is 5 to 20 letters, digits or hyphens; the refusal doesn't repeat it", () => {
    for (const bad of ["1234", "A".repeat(21), "12345_678", "ßßßß", "١٢٣٤٥٦", "1".repeat(5_000)]) {
      const issues = TAX_NUMBER.safeParse(bad).error?.issues.map((i) => i.message);
      expect(issues, bad.slice(0, 25)).toEqual([MESSAGE]);
    }
  });

  const input = {
    applicationId: "0193a5c0-0000-7000-8000-000000000001",
    plan: "lifetime",
    startsOn: "2026-12-29",
    expiresOn: null,
    payment: { amountPence: 100, method: "cash", reference: null, paidOn: "2026-12-29" },
    template: "cafe",
    tagUid: "04AABBCCDDEEFF",
  };

  it("[P5-14] the application's id is read in lower case, as the database has it", () => {
    const upper = { ...input, applicationId: input.applicationId.toUpperCase() };
    expect(ACTIVATION_INPUT.parse(upper).applicationId).toBe(input.applicationId);
  });

  it("[IC-5] is optional when a shop is approved", () => {
    expect(ACTIVATION_INPUT.parse(input).taxNumber).toBeNull();
    expect(ACTIVATION_INPUT.parse({ ...input, taxNumber: "" }).taxNumber).toBeNull();
    expect(ACTIVATION_INPUT.parse({ ...input, taxNumber: "ab 123" }).taxNumber).toBe("AB123");
  });
});

describe("[IC-5] a payment in the shop's currency", () => {
  const pay = (v: Record<string, unknown>) =>
    PAYMENT_INPUT.safeParse({
      amountPence: 1900,
      method: "card",
      reference: null,
      paidOn: "2026-12-29",
      ...v,
    });

  it("[IC-5] an old form names no currency: it showed pounds", () => {
    expect(pay({}).data?.shownCurrency).toBe("GBP");
    expect(pay({ shownCurrency: "SAR" }).data?.shownCurrency).toBe("SAR");
    expect(pay({ shownCurrency: "USD" }).success).toBe(false);
    expect(pay({ currency: "SAR" }).success).toBe(false);
  });

  it("[P5-14] the reference is trimmed, an empty one is none, and it has at most 80 characters", () => {
    expect(pay({ reference: " INV 42 " }).data?.reference).toBe("INV 42");
    expect(pay({ reference: "   " }).data?.reference).toBeNull();
    expect(pay({ reference: "x".repeat(80) }).success).toBe(true);
    expect(pay({ reference: "x".repeat(81) }).error?.issues.map((i) => i.message)).toEqual([
      "Use 80 characters or fewer.",
    ]);
  });

  it("[IC-5] the limit is the shown currency's own", () => {
    for (const c of CURRENCIES) {
      expect(pay({ shownCurrency: c, amountPence: LISTING_PRICE_MAX[c] }).success).toBe(true);
      expect(pay({ shownCurrency: c, amountPence: LISTING_PRICE_MAX[c] + 1 }).success).toBe(false);
    }
    expect(pay({ amountPence: 10_000_001 }).success).toBe(false);
    expect(pay({ shownCurrency: "INR", amountPence: 0 }).success).toBe(false);
    expect(
      pay({ shownCurrency: "SAR", amountPence: 50_000_001 }).error?.issues.map((i) => [
        i.path.join("."),
        i.message,
      ]),
    ).toEqual([["amountPence", "Enter an amount up to SAR\u00a0500,000.00."]]);
  });

  it("[IC-5] M1: a form that showed another currency is refused", () => {
    expect(shownCurrencyProblem("GBP", "GBP")).toBeNull();
    expect(shownCurrencyProblem("INR", "INR")).toBeNull();
    expect(shownCurrencyProblem("GBP", "SAR")).toBe(
      "This amount is in SAR, but the page showed £. Please reload the page and try again.",
    );
  });
});
