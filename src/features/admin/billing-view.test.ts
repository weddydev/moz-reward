import { describe, expect, it } from "vitest";
import { type Currency, LISTING_PRICE_MAX } from "@/lib/money";
import { NO_PLAN_PRICES, planPrice } from "@/lib/plan-prices";
import {
  activationDefaults,
  amountLabel,
  amountProblem,
  amountUnit,
  checklist,
  parseAmount,
  parseVatPercent,
  planStanding,
  templateFor,
  vatPercentText,
} from "./billing-view";
import {
  encodeAppCursor,
  parseAppTab,
  parseCursor,
  parsePlanFilter,
  parsePlansPage,
} from "./params";

describe("[P2-09] admin billing view helpers", () => {
  it("[P2-09] applications tab from the URL: known values only, else Pending", () => {
    expect(parseAppTab("approved")).toBe("approved");
    expect(parseAppTab(["rejected", "x"])).toBe("rejected");
    expect(parseAppTab("pending")).toBe("pending");
    expect(parseAppTab(undefined)).toBe("pending");
    expect(parseAppTab("APPROVED")).toBe("pending");
    expect(parseAppTab("'; drop table")).toBe("pending");
  });

  it("[P2-09] keyset cursor from the URL: a malformed or foreign value is the first page", () => {
    const at = "2026-12-03 09:14:05.123456+00";
    const id = "0193a3c4-5b6d-7e8f-9a0b-1c2d3e4f5a6b";
    const encoded = Buffer.from(`${at}|${id}`, "utf8").toString("base64url");
    expect(parseCursor(encoded)).toEqual({ at, id });
    expect(encodeAppCursor({ at, id })).toBe(encoded);
    expect(parseCursor(undefined)).toBeNull();
    expect(parseCursor("not base64!")).toBeNull();
    expect(parseCursor(Buffer.from(`yesterday|${id}`).toString("base64url"))).toBeNull();
    expect(parseCursor(Buffer.from(`${at}|${id}|extra`).toString("base64url"))).toBeNull();
    expect(parseCursor("A".repeat(400))).toBeNull();
  });

  it("[P2-09] plans filter and page from the URL", () => {
    expect(parsePlanFilter("monthly")).toBe("monthly");
    expect(parsePlanFilter("lifetime")).toBe("lifetime");
    expect(parsePlanFilter("all")).toBeNull();
    expect(parsePlanFilter(undefined)).toBeNull();
    expect(parsePlanFilter("weekly")).toBeNull();
    expect(parsePlansPage("2")).toBe(2);
    expect(parsePlansPage("0")).toBe(0);
    expect(parsePlansPage("-1")).toBe(0);
    expect(parsePlansPage("1e9")).toBe(0);
    expect(parsePlansPage("99999")).toBe(0);
    expect(parsePlansPage(undefined)).toBe(0);
  });

  it("[P2-09] pounds typed by an admin → pence; anything odd is null", () => {
    expect(parseAmount("19", "GBP")).toBe(1900);
    expect(parseAmount("£19.00", "GBP")).toBe(1900);
    expect(parseAmount(" 299.5 ", "GBP")).toBe(29950);
    expect(parseAmount("1,299.99", "GBP")).toBe(129999);
    expect(parseAmount("0.01", "GBP")).toBe(1);
    expect(parseAmount("0", "GBP")).toBeNull();
    expect(parseAmount("", "GBP")).toBeNull();
    expect(parseAmount("19.999", "GBP")).toBeNull();
    expect(parseAmount("-5", "GBP")).toBeNull();
    expect(parseAmount("abc", "GBP")).toBeNull();
    expect(parseAmount("100000.01", "GBP")).toBeNull();
    expect(parseAmount("100000", "GBP")).toBe(10_000_000);
  });

  it("[IC-5] an amount is read in the shop's currency, with its sign or without, up to its own limit", () => {
    expect(parseAmount("SAR 1,250.5", "SAR")).toBe(125_050);
    expect(parseAmount("sar 95", "SAR")).toBe(9_500);
    expect(parseAmount("₹ 1250", "INR")).toBe(125_000);
    expect(parseAmount("1250", "PKR")).toBe(125_000);
    expect(parseAmount("2,00,000", "INR")).toBe(20_000_000);
    for (const [currency, max] of Object.entries(LISTING_PRICE_MAX) as [Currency, number][]) {
      expect(parseAmount(String(max / 100), currency)).toBe(max);
      expect(parseAmount(`${String(max / 100)}.01`, currency)).toBeNull();
      expect(parseAmount("1.234", currency)).toBeNull();
      expect(parseAmount("0", currency)).toBeNull();
    }
    // Another currency's sign is never dropped: £299 must not become SAR 299.
    expect(parseAmount("£299", "SAR")).toBeNull();
    expect(parseAmount("SAR 299", "GBP")).toBeNull();
    expect(amountUnit("GBP")).toBe("pounds");
    expect(amountUnit("SAR")).toBe("Saudi riyals");
    expect(amountUnit("INR")).toBe("Indian rupees");
  });

  it("[IC-5] labels, refusals and listed prices name the currency; no pound price is offered abroad", () => {
    expect(amountLabel("Amount paid", "GBP")).toBe("Amount paid (£)");
    expect(amountLabel("Amount paid", "INR")).toBe("Amount paid (₹)");
    expect(amountProblem("GBP", 19)).toBe("Enter the amount paid in pounds, like 19.00.");
    expect(amountProblem("PKR", 120)).toBe(
      "Enter the amount paid in Pakistani rupees, like 24000.00.",
    );
    expect(planPrice("monthly", "GBP", NO_PLAN_PRICES)).toBe(1900);
    expect(planPrice("lifetime", "GBP", NO_PLAN_PRICES)).toBe(29_900);
    expect(planPrice("monthly", "SAR", NO_PLAN_PRICES)).toBeNull();
  });

  it("[IC-5] the activation form opens with the saved price, or an empty amount when none is set", () => {
    expect(activationDefaults("monthly", "2026-12-29", 9_500).amount).toBe("95.00");
    expect(activationDefaults("lifetime", "2026-12-29", 2_999_900).amount).toBe("29999.00");
    expect(activationDefaults("monthly", "2026-12-29", null).amount).toBe("");
  });

  it("[P2-09] VAT rate as a percentage ↔ basis points", () => {
    expect(parseVatPercent("20")).toBe(2000);
    expect(parseVatPercent("20%")).toBe(2000);
    expect(parseVatPercent("5.5")).toBe(550);
    expect(parseVatPercent("12.55")).toBe(1255);
    expect(parseVatPercent("12.555")).toBeNull();
    expect(parseVatPercent("0")).toBeNull();
    expect(parseVatPercent("101")).toBeNull();
    expect(parseVatPercent("")).toBeNull();
    expect(vatPercentText(2000)).toBe("20");
    expect(vatPercentText(550)).toBe("5.5");
    expect(vatPercentText(null)).toBe("");
  });

  it("[P2-09] activation defaults: the applied plan, today, one month, the listed price", () => {
    expect(
      activationDefaults("monthly", "2026-12-03", planPrice("monthly", "GBP", NO_PLAN_PRICES)),
    ).toEqual({
      plan: "monthly",
      startsOn: "2026-12-03",
      expiresOn: "2027-01-03",
      amount: "19.00",
      paidOn: "2026-12-03",
    });
    expect(
      activationDefaults("lifetime", "2026-01-31", planPrice("lifetime", "GBP", NO_PLAN_PRICES)),
    ).toEqual({
      plan: "lifetime",
      startsOn: "2026-01-31",
      expiresOn: "",
      amount: "299.00",
      paidOn: "2026-01-31",
    });
    // The month's end clamps (31 Jan → 28 Feb).
    expect(
      activationDefaults("monthly", "2026-01-31", planPrice("monthly", "GBP", NO_PLAN_PRICES))
        .expiresOn,
    ).toBe("2026-02-28");
  });

  it("[P2-09] plan standing: lifetime, active, expiring (≤ 14 days), grace (7 days), lapsed; closed shops say so", () => {
    const today = "2026-12-03";
    expect(planStanding("lifetime", null, "active", today)).toEqual({
      tone: "open",
      label: "Lifetime",
    });
    expect(planStanding("monthly", "2027-01-03", "active", today)).toEqual({
      tone: "open",
      label: "Active",
    });
    expect(planStanding("monthly", "2026-12-17", "active", today)).toEqual({
      tone: "warning",
      label: "Expires in 14 days",
    });
    expect(planStanding("monthly", "2026-12-04", "active", today)).toEqual({
      tone: "warning",
      label: "Expires tomorrow",
    });
    expect(planStanding("monthly", "2026-12-03", "active", today)).toEqual({
      tone: "warning",
      label: "Expires today",
    });
    expect(planStanding("monthly", "2026-12-02", "active", today)).toEqual({
      tone: "warning",
      label: "Grace period, 6 days left",
    });
    expect(planStanding("monthly", "2026-11-26", "active", today)).toEqual({
      tone: "warning",
      label: "Grace period, last day",
    });
    expect(planStanding("monthly", "2026-11-25", "active", today)).toEqual({
      tone: "closed",
      label: "Lapsed",
    });
    expect(planStanding("monthly", "2027-01-03", "suspended", today)).toEqual({
      tone: "closed",
      label: "Suspended",
    });
    expect(planStanding("lifetime", null, "closed", today)).toEqual({
      tone: "closed",
      label: "Closed",
    });
  });

  it("[P2-09] activation checklist follows the form; nothing is ticked by default but the template", () => {
    const empty = checklist({
      currency: "GBP",
      settingsReady: false,
      amount: "",
      paidOn: "",
      startsOn: "",
      expiresOn: "",
      plan: "monthly",
      tagUid: "",
    });
    expect(empty.map((i) => i.done)).toEqual([false, false, false, false]);
    const full = checklist({
      currency: "GBP",
      settingsReady: true,
      amount: "19.00",
      paidOn: "2026-12-03",
      startsOn: "2026-12-03",
      expiresOn: "2027-01-03",
      plan: "monthly",
      tagUid: "04A1B2C3D4E5F6",
    });
    expect(full.map((i) => i.done)).toEqual([true, true, true, true]);
    expect(full.map((i) => i.label)).toEqual([
      "Invoice details set",
      "Payment recorded",
      "Plan and dates set",
      "NFC tag ID entered",
    ]);
    // Lifetime needs no expiry.
    expect(
      checklist({
        currency: "GBP",
        settingsReady: true,
        amount: "299",
        paidOn: "2026-12-03",
        startsOn: "2026-12-03",
        expiresOn: "",
        plan: "lifetime",
        tagUid: "x",
      })[2]?.done,
    ).toBe(true);
    // A bad amount isn't a recorded payment.
    expect(
      checklist({
        currency: "GBP",
        settingsReady: true,
        amount: "abc",
        paidOn: "2026-12-03",
        startsOn: "2026-12-03",
        expiresOn: "2027-01-03",
        plan: "monthly",
        tagUid: "x",
      })[1]?.done,
    ).toBe(false);
  });

  it("[P2-09] the suggested loyalty template follows the category; unknown keys get the café one", () => {
    expect(templateFor("cafe")).toBe("cafe");
    expect(templateFor("coffee-shop")).toBe("cafe");
    expect(templateFor("bakery")).toBe("cafe");
    expect(templateFor("restaurant")).toBe("restaurant");
    expect(templateFor("pub")).toBe("restaurant");
    expect(templateFor("barber")).toBe("beauty");
    expect(templateFor("beauty-salon")).toBe("beauty");
    expect(templateFor("grocer")).toBe("retail");
    expect(templateFor("something-new")).toBe("cafe");
  });
});
