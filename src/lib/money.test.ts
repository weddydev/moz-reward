import { describe, expect, it } from "vitest";
import { COUNTRIES, COUNTRY_CODES, countryOfCurrency } from "./countries";
import {
  CURRENCIES,
  CURRENCY_INFO,
  currencyOf,
  earnUnit,
  formatMoney,
  formatMoneyShort,
  formatPence,
  isCurrency,
  LISTING_PRICE_MAX,
  localiseText,
  stripSign,
} from "./money";

/** A no-break space reads as a space on screen; the tests compare what is read. */
const read = (s: string): string => s.replace(/\u00a0/g, " ");

describe("[DI-03] money in the shop's own currency", () => {
  it("formats each currency as the brief says", () => {
    expect(read(formatMoney(2_500, "SAR"))).toBe("SAR 25.00");
    expect(formatMoney(2_500, "INR")).toBe("₹25.00");
    expect(read(formatMoney(2_500, "PKR"))).toBe("PKR 25.00");
    expect(read(formatMoney(123_456_789, "PKR"))).toBe("PKR 1,234,567.89");
    expect(formatMoney(5, "INR")).toBe("₹0.05");
    expect(read(formatMoney(-2_500, "SAR"))).toBe("-SAR 25.00");
  });

  it("pounds are exactly formatPence", () => {
    for (const p of [0, 5, 840, 100_000, 123_456_789, -250])
      expect(formatMoney(p, "GBP")).toBe(formatPence(p));
    expect(formatPence(840)).toBe("£8.40");
  });

  it("the code never splits from its number over two lines", () => {
    expect(formatMoney(100, "SAR")).toBe("SAR\u00a01.00");
  });

  it("short form drops the decimals of a whole amount only", () => {
    expect(formatMoneyShort(12_000, "GBP")).toBe("£120");
    expect(read(formatMoneyShort(12_000, "SAR"))).toBe("SAR 120");
    expect(formatMoneyShort(12_050, "INR")).toBe("₹120.50");
  });

  it("the currency comes from the country; an unknown or missing one reads as the UK", () => {
    expect(COUNTRY_CODES.map((c) => currencyOf(c))).toEqual(["GBP", "SAR", "INR", "PKR"]);
    for (const c of [undefined, "", "sa", "US", "toString", "__proto__"])
      expect(currencyOf(c)).toBe("GBP");
    for (const c of COUNTRY_CODES) {
      expect(COUNTRIES[c].currency).toBe(currencyOf(c));
      expect(countryOfCurrency(currencyOf(c))).toBe(c);
    }
    expect(["gbp", "USD", "", null, 1].some(isCurrency)).toBe(false);
  });

  it("price caps are £100,000 and its rough equals, inside a Postgres integer", () => {
    for (const c of CURRENCIES) {
      expect(LISTING_PRICE_MAX[c]).toBe(LISTING_PRICE_MAX.GBP * CURRENCY_INFO[c].perPound);
      expect(LISTING_PRICE_MAX[c]).toBeLessThanOrEqual(2 ** 31 - 1);
    }
  });

  it("names the spend that earns gold, and strips only the currency's own sign", () => {
    expect(CURRENCIES.map((c) => read(earnUnit(c)))).toEqual(["£1", "SAR 5", "₹100", "PKR 200"]);
    expect(stripSign(" £ 8", "GBP")).toBe("8");
    expect(stripSign("sar 8", "SAR")).toBe("8");
    expect(stripSign("₹8", "INR")).toBe("8");
    expect(stripSign("£8", "SAR")).toBe("£8");
  });

  it("our own starter texts lose the pound sign outside the UK, and stay as written in it", () => {
    expect(localiseText("£15 off your bill", "GBP")).toBe("£15 off your bill");
    expect(localiseText("£15 off your bill", "SAR")).toBe("SAR 75 off your bill");
    expect(localiseText("£10 voucher", "INR")).toBe("₹1,000 voucher");
    expect(localiseText("Free pastry", "PKR")).toBe("Free pastry");
  });
});
