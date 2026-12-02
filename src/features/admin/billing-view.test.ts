import { describe, expect, it } from "vitest";
import {
  activationDefaults,
  checklist,
  parsePounds,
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
    expect(parsePounds("19")).toBe(1900);
    expect(parsePounds("£19.00")).toBe(1900);
    expect(parsePounds(" 299.5 ")).toBe(29950);
    expect(parsePounds("1,299.99")).toBe(129999);
    expect(parsePounds("0.01")).toBe(1);
    expect(parsePounds("0")).toBeNull();
    expect(parsePounds("")).toBeNull();
    expect(parsePounds("19.999")).toBeNull();
    expect(parsePounds("-5")).toBeNull();
    expect(parsePounds("abc")).toBeNull();
    expect(parsePounds("100000.01")).toBeNull();
    expect(parsePounds("100000")).toBe(10_000_000);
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
    expect(activationDefaults("monthly", "2026-12-03")).toEqual({
      plan: "monthly",
      startsOn: "2026-12-03",
      expiresOn: "2027-01-03",
      amount: "19.00",
      paidOn: "2026-12-03",
    });
    expect(activationDefaults("lifetime", "2026-01-31")).toEqual({
      plan: "lifetime",
      startsOn: "2026-01-31",
      expiresOn: "",
      amount: "299.00",
      paidOn: "2026-01-31",
    });
    // The month's end clamps (31 Jan → 28 Feb).
    expect(activationDefaults("monthly", "2026-01-31").expiresOn).toBe("2026-02-28");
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
