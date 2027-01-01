import { describe, expect, it } from "vitest";
import { customerView } from "@/features/customers/view";
import { listingPayload, emptyDraft, parsePrice } from "@/features/marketplace/sell-model";
import { previewGold } from "@/features/requests/approve-pad";
import { parsePounds, queueRows } from "@/features/requests/view";
import { vaultView } from "@/features/vault/view";
import { pence } from "@/lib/brand";
import { purchaseLine } from "@/lib/celebration";
import { customerExportHead } from "@/lib/customer-export";
import { calculateAward } from "@/lib/loyalty/engine";
import {
  describeChanges,
  describeEarn,
  type ProgrammeVersion,
  TEMPLATES,
  templateRules,
} from "@/lib/loyalty/programme";
import { listingEditInput, listingInput, priceLabel } from "@/lib/marketplace/listing";
import { type Currency, LISTING_PRICE_MAX } from "@/lib/money";
import { quickPickPriceMax, validateQuickPicks } from "@/lib/shop-settings";
import { receiptLines } from "@/server/jobs/receipt-pdf";
import { capMessage } from "@/server/services/approvals";

/** DI-03 step C: every place a non-UK shop's or listing's money is read, said or limited. */
const read = (s: string | undefined): string => (s ?? "").replace(/\u00a0/g, " ");
const NOW = new Date("2026-12-22T10:00:00Z");
const PAST = new Date("2026-01-01T00:00:00Z");

const perPound = (over: Partial<ProgrammeVersion> = {}): ProgrammeVersion => ({
  ...TEMPLATES.restaurant.rules,
  id: "v1",
  version: 1,
  activeFrom: PAST,
  rewardsFrom: PAST,
  createdAt: PAST,
  ...over,
});

const base = {
  title: "Road bike",
  description: "Collection only.",
  pricePence: 12_000,
  category: "sports",
  area: "Riyadh",
  sellerType: "private",
  photoIds: [],
  rulesAccepted: true,
} as const;
const HOME_PHONE: Record<Currency, [string, string]> = {
  GBP: ["07911 123456", "+447911123456"],
  SAR: ["050 123 4567", "+966501234567"],
  INR: ["98765 43210", "+919876543210"],
  PKR: ["0301 2345678", "+923012345678"],
};
const field = (r: ReturnType<typeof listingInput.safeParse>): [string, string] | null =>
  r.success ? null : [String(r.error.issues[0]?.path[0]), read(r.error.issues[0]?.message)];

describe("[DI-03] Market listing input", () => {
  it.each(["GBP", "SAR", "INR", "PKR"] as const)("%s: its own cap and local phone", (currency) => {
    const [typed, e164] = HOME_PHONE[currency];
    const at = (pricePence: number) =>
      listingInput.safeParse({ ...base, currency, phone: typed, pricePence });
    const ok = at(LISTING_PRICE_MAX[currency]);
    expect(ok.success && ok.data.phone).toBe(e164);
    expect(ok.success && ok.data.currency).toBe(currency);
    expect(field(at(LISTING_PRICE_MAX[currency] + 1))?.[0]).toBe("pricePence");
    expect(field(at(-1))?.[0]).toBe("pricePence");
  });

  it("says the cap in the listing's currency; pounds keep their words", () => {
    const over = (currency?: Currency) =>
      field(
        listingInput.safeParse({
          ...base,
          phone: "+447911123456",
          pricePence: 3e9,
          ...(currency ? { currency } : {}),
        }),
      )?.[1];
    expect(over()).toBe("Enter a price in pounds and pence (0 for free), up to £100,000.");
    expect(over("SAR")).toBe("Enter a price in SAR (0 for free), up to SAR 500,000.");
    expect(over("INR")).toBe("Enter a price in ₹ (0 for free), up to ₹10,000,000.");
  });

  it("[P5-14] an area that can't be used is refused in words that fit the currency", () => {
    const area = (value: string, currency?: Currency) => {
      const phone = HOME_PHONE[currency ?? "GBP"][0];
      const body = { ...base, phone, area: value, ...(currency ? { currency } : {}) };
      return field(listingInput.safeParse(body));
    };
    expect(area("12 High Street")).toEqual([
      "area",
      "Please don't add a house number or street. Your town or postcode district is enough.",
    ]);
    for (const currency of ["SAR", "INR", "PKR"] as const) {
      for (const value of ["", "12 Olaya Street", "x".repeat(41), "NW1 7JL", "حي"]) {
        const refused = area(value, currency);
        expect(refused?.[0]).toBe("area");
        expect(refused?.[1]).not.toMatch(/postcode|NW1|Camden/);
      }
      expect(area("Gulberg", currency)).toBeNull();
    }
  });

  it("[P5-14] only a listing in pounds gets a UK district from its area (follow-up 507)", () => {
    const placed = (currency: Currency) =>
      listingInput.parse({ ...base, currency, phone: HOME_PHONE[currency][0], area: "g10" }).area;
    expect(placed("GBP")).toEqual({ label: "G10", district: "G10" });
    for (const currency of ["SAR", "INR", "PKR"] as const) {
      expect(placed(currency)).toEqual({ label: "G10", district: null });
    }
  });

  it("an unknown currency is refused under its own field, on a new listing and an edit", () => {
    for (const currency of ["USD", "sar", "", null, 1]) {
      const body = { ...base, phone: "07911 123456", currency };
      expect(field(listingInput.safeParse(body))).toEqual([
        "currency",
        "Choose a currency from the list.",
      ]);
      const edit = { ...body, listingId: "0190f0c0-0000-7000-8000-000000000001", version: 1 };
      expect(listingEditInput.safeParse(edit).success).toBe(false);
    }
  });

  it("a number with a country code may be from any of the four; a local one only from the currency's", () => {
    const phone = (currency: Currency, value: string) =>
      field(listingInput.safeParse({ ...base, currency, phone: value }));
    expect(phone("GBP", "+966 50 123 4567")).toBeNull();
    expect(phone("SAR", "00447911123456")).toBeNull();
    expect(phone("GBP", "050 123 4567")?.[0]).toBe("phone");
    expect(phone("SAR", "07911 123456")?.[0]).toBe("phone");
    expect(phone("SAR", "+1 202 555 0143")?.[0]).toBe("phone");
    expect(phone("GBP", "12345")?.[1]).toBe("Enter a UK phone number buyers can call.");
  });

  it("the form reads and sends the price in the picked currency; a pounds listing sends no currency", () => {
    expect(parsePrice("SAR 1,200", "SAR")).toBe(120_000);
    expect(parsePrice("₹1,20,000", "INR")).toBe(12_000_000);
    expect(parsePrice("1,20,000", "GBP")).toBeNull();
    expect(parsePrice("£120", "SAR")).toBeNull();
    const draft = { ...emptyDraft(), price: "120" };
    expect(listingPayload(draft)).not.toHaveProperty("currency");
    expect(listingPayload({ ...draft, currency: "PKR" })).toMatchObject({
      currency: "PKR",
      pricePence: 12_000,
    });
  });

  it("a card shows the listing's own currency; one cached before DI-03 reads as pounds", () => {
    expect(read(priceLabel(12_000, "SAR"))).toBe("SAR 120");
    expect(priceLabel(12_050, "INR")).toBe("₹120.50");
    expect(priceLabel(0, "PKR")).toBe("Free");
    expect(priceLabel(12_000, undefined)).toBe("£120");
  });
});

describe("[DI-03] the shop's own money", () => {
  it("gold per £1 becomes gold per SAR 5, ₹100 or PKR 200, rounded down once", () => {
    const gold = (amount: number, unit?: number) =>
      calculateAward({
        versions: [perPound()], // 10 gold per £1
        amountPence: pence(amount),
        requestedAt: NOW,
        multipliers: [],
        streak: { weeks: 0, lastWeekStart: null },
        ...(unit === undefined ? {} : { perPound: unit }),
      }).earned;
    expect(gold(2_500)).toBe(250);
    expect(gold(2_500, 1)).toBe(250);
    expect(gold(12_500, 5)).toBe(250); // SAR 125
    expect(gold(250_000, 100)).toBe(250); // ₹2,500
    expect(gold(500_000, 200)).toBe(250); // PKR 5,000
    expect(gold(249, 5)).toBe(4); // SAR 2.49 is 4.98
  });

  it("the approve form's preview uses the shop's currency", () => {
    const ctx = {
      versions: [perPound()],
      requestedAt: NOW,
      streak: { weeks: 0, lastWeekStart: null },
      cap: { pence: 10_000_000, gold: 500 },
      limit: null,
    };
    expect(previewGold({ ...ctx, currency: "PKR" }, 500_000)).toMatchObject({ gold: 250 });
    expect(previewGold(ctx, 2_500)).toMatchObject({ gold: 250 });
  });

  it("amounts are typed with the shop's sign or none", () => {
    expect(parsePounds("SAR 12.50", "SAR")).toEqual({ ok: true, pence: 1_250 });
    expect(parsePounds("₹8", "INR")).toEqual({ ok: true, pence: 800 });
    expect(parsePounds("£8", "SAR")).toEqual({
      ok: false,
      message: "Enter the amount in SAR, like 12.50.",
    });
    const over = parsePounds("100000.01", "PKR");
    expect(over.ok ? "" : read(over.message)).toBe("Enter an amount up to PKR 100,000.00.");
  });

  it("a request row carries a non-UK shop's country and its proposal's currency; a UK row neither", () => {
    const row = (country: string) =>
      queueRows(
        [
          {
            id: "r1",
            status: "awaiting_owner",
            requestedAt: NOW,
            member: null,
            purchaseCount: 0,
            lastVisitAt: null,
            items: [],
            amountPence: 4_250,
            awardGold: 43,
          } as unknown as Parameters<typeof queueRows>[0][number],
        ],
        { versions: [perPound()], role: "owner", now: NOW, country },
      )[0];
    expect(read(row("SA")?.proposal?.text)).toBe("SAR 42.50 · +43 gold");
    expect(row("SA")?.country).toBe("SA");
    expect(row("GB")?.proposal?.text).toBe("£42.50 · +43 gold");
    expect(row("GB")).not.toHaveProperty("country");
  });

  it("the cap message, the celebration, the receipt PDF and the export header name the currency", () => {
    expect(read(capMessage({ pence: 250_000, gold: 500 }, "SAR"))).toContain(
      "(SAR 2,500 or 500 gold)",
    );
    expect(capMessage({ pence: 50_000, gold: 500 })).toContain("(£500 or 500 gold)");
    expect(read(purchaseLine("Al Bait", 840, "SA"))).toBe("Al Bait · SAR 8.40 purchase");
    const receipt = {
      shopName: "Chai Point",
      address: null,
      vatNumber: null,
      requestedAt: NOW.toISOString(),
      approvedAt: NOW.toISOString(),
      items: [],
      amountPence: 125_000,
      goldEarned: 1,
      bonusGold: 0,
      staffInitials: "",
    };
    const amount = (country?: "SA" | "IN") =>
      receiptLines(1, { ...receipt, country }).find(([label]) => label === "Amount")?.[1];
    expect(amount()).toBe("£1,250.00");
    expect(amount("SA")).toBe("SAR 1,250.00");
    // Helvetica has no rupee sign.
    expect(amount("IN")).toBe("INR 1,250.00");
    expect(customerExportHead()).toContain("Total spend (£)");
    expect(customerExportHead("PKR")).toContain("Total spend (PKR)");
  });

  it("a member's spend and average are in the shop's currency", () => {
    const row = {
      membershipId: "m",
      erased: false,
      leftAt: null,
      name: "Aisha Khan",
      memberId: null,
      joinedAt: PAST,
      visits: 2,
      lastVisitAt: null,
      totalSpendPence: 5_000,
      ingotSize: null,
      progressGold: 0,
      tier: "bronze",
    } as unknown as Parameters<typeof customerView>[0];
    const v = customerView(row, NOW, "PK");
    expect([v.spend, v.averageSpend].map(read)).toEqual(["PKR 50.00", "PKR 25.00"]);
    expect(customerView(row, NOW, "GB").spend).toBe("£50.00");
  });

  it("the programme says its rate, its history and its starter texts in the shop's currency", () => {
    const r = { earnMode: "per_pound", earnRate: 10 } as const;
    expect(read(describeEarn(r, "SAR"))).toBe("10 gold per SAR 5 spent");
    expect(describeEarn(r)).toBe("10 gold per £1 spent");
    const next = perPound({ earnRate: 20 });
    expect(describeChanges(perPound(), next, "INR")).toEqual([
      "Earning: 10 gold per ₹100 spent → 20 gold per ₹100 spent",
    ]);
    expect(templateRules("restaurant", "SAR").mainReward.text).toBe("SAR 75 off your bill");
    expect(templateRules("restaurant")).toBe(TEMPLATES.restaurant.rules);
    const vault = (country?: string) =>
      vaultView(
        {
          progressGold: 0,
          ingotsCompleted: 0,
          joinedAt: PAST,
          ingotStartedAt: null,
          tier: "bronze",
          streakWeeks: 0,
          streakLastWeekStart: null,
          goldShortfall: 0,
          versions: [perPound()],
          ...(country ? { country } : {}),
        },
        NOW,
      )?.howItWorks.earn;
    expect(vault("IN")).toBe("Collect 10 gold for every ₹100 you spend.");
    expect(vault()).toBe("Collect 10 gold for every £1 you spend.");
  });

  it("quick-pick prices are bounded in the shop's currency, never above one award's amount", () => {
    expect(quickPickPriceMax("GBP")).toBe(1_000_000);
    expect(quickPickPriceMax("SAR")).toBe(5_000_000);
    expect(quickPickPriceMax("PKR")).toBe(10_000_000);
    const pick = [{ label: "Family platter", pricePence: 1_500_000 }];
    expect(validateQuickPicks(pick).ok).toBe(false);
    expect(validateQuickPicks(pick, "PKR").ok).toBe(true);
  });
});
