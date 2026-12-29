import { describe, expect, it } from "vitest";
import { listingEditInput, listingInput } from "@/lib/marketplace/listing";
import {
  charCount,
  emptyDraft,
  fieldErrorsOf,
  listingPayload,
  myListingView,
  parsePrice,
  priceInputOf,
  type SellDraft,
} from "./sell-model";

const ID = "0199d3e0-0000-7000-8000-000000000001";
const PHOTO = "0199d3e0-0000-7000-8000-0000000000aa";

const draft = (over: Partial<SellDraft> = {}): SellDraft => ({
  ...emptyDraft(),
  title: " Road bike ",
  description: "Barely used.",
  price: "120",
  category: "sports",
  phone: "07911 123456",
  area: "Camden, NW1",
  rulesAccepted: true,
  photos: [{ uploadId: PHOTO, url: "/p" }],
  ...over,
});

describe("[P4-01] sell form model", () => {
  it("parses prices in pounds: whole, pence, £ sign, commas, Free; refuses negatives, fractions of a penny and words", () => {
    expect(parsePrice("120")).toBe(12_000);
    expect(parsePrice("12.5")).toBe(1_250);
    expect(parsePrice("12.50")).toBe(1_250);
    expect(parsePrice("£1,200")).toBe(120_000);
    expect(parsePrice(" £0 ")).toBe(0);
    expect(parsePrice("free")).toBe(0);
    expect(parsePrice("Free")).toBe(0);
    expect(parsePrice("0.07")).toBe(7);
    for (const bad of ["", "-5", "12.345", "abc", "1e3", "12.", ".5", "£", "1,2,3.4.5"])
      expect(parsePrice(bad), bad).toBeNull();
  });

  it("shows a stored price back in the field: whole pounds bare, else two decimals", () => {
    expect(priceInputOf(12_000)).toBe("120");
    expect(priceInputOf(1_250)).toBe("12.50");
    expect(priceInputOf(0)).toBe("0");
    expect(priceInputOf(7)).toBe("0.07");
  });

  it("counts characters as the server does (an emoji is one)", () => {
    expect(charCount("abc")).toBe(3);
    expect(charCount("🚲 bike")).toBe(6);
  });

  it("a create payload the server's schema accepts: private sellers send no business fields", () => {
    const body = listingPayload(draft());
    expect(body).toEqual({
      title: " Road bike ",
      description: "Barely used.",
      pricePence: 12_000,
      category: "sports",
      area: "Camden, NW1",
      sellerType: "private",
      phone: "07911 123456",
      phoneHidden: false,
      photoIds: [PHOTO],
      rulesAccepted: true,
    });
    expect(listingInput.safeParse(body).success).toBe(true);
  });

  it('[P4-03] "Hide my number" travels in create and edit payloads; the server keeps it (no default un-hide on edit)', () => {
    const created = listingPayload(draft({ phoneHidden: true }));
    expect(created.phoneHidden).toBe(true);
    expect(listingInput.parse(created).phoneHidden).toBe(true);
    // A create without the field (an older client) shows the number, as before P4-03.
    const { phoneHidden: _omit, ...older } = created;
    expect(listingInput.parse(older).phoneHidden).toBe(false);
    const edited = listingPayload(draft({ phoneHidden: true }), { listingId: ID, version: 2 });
    expect(listingEditInput.parse(edited).phoneHidden).toBe(true);
    // An edit that leaves it out keeps the listing's current state (undefined, not false).
    const { phoneHidden: _gone, ...bare } = edited;
    expect(listingEditInput.parse(bare).phoneHidden).toBeUndefined();
    expect(listingInput.safeParse({ ...created, phoneHidden: "yes" }).success).toBe(false);
  });

  it("a business payload carries the business name and address", () => {
    const body = listingPayload(
      draft({ sellerType: "business", businessName: "Retro Ltd", businessAddress: "1 High St" }),
    );
    expect(body).toMatchObject({ businessName: "Retro Ltd", businessAddress: "1 High St" });
    expect(listingInput.safeParse(body).success).toBe(true);
  });

  it("an edit payload names the listing and version and leaves a blank number out (the sealed one stays)", () => {
    const body = listingPayload(draft({ phone: "  " }), { listingId: ID, version: 3 });
    expect(body).toMatchObject({ listingId: ID, version: 3 });
    expect("phone" in body).toBe(false);
    expect(listingEditInput.safeParse(body).success).toBe(true);
    expect(listingPayload(draft(), { listingId: ID, version: 3 })).toMatchObject({
      phone: "07911 123456",
    });
  });

  it("an unreadable price is sent as NaN so the server's own message comes back; an unticked box stays false", () => {
    const body = listingPayload(draft({ price: "abc", rulesAccepted: false }));
    expect(Number.isNaN(body.pricePence)).toBe(true);
    expect(body.rulesAccepted).toBe(false);
    expect(listingInput.safeParse(body).success).toBe(false);
  });

  it("field errors: the first message per field, the area and photos under their own names", () => {
    expect(
      fieldErrorsOf({
        title: ["Too long", "Other"],
        area: ["Bad area"],
        photoIds: ["Add up to 5"],
      }),
    ).toEqual({ title: "Too long", area: "Bad area", photoIds: "Add up to 5" });
    expect(fieldErrorsOf(undefined)).toEqual({});
  });

  it("My listings: the state's words and which actions each state offers", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const later = "2027-01-10T12:00:00Z";
    const past = "2026-12-10T12:00:00Z";
    expect(myListingView({ status: "active", expiresAt: later }, now)).toEqual({
      label: "Live",
      tone: "open",
      edit: true,
      renew: true,
      sold: true,
      remove: true,
      line: "Ends 10 Jan 2027",
    });
    expect(myListingView({ status: "active", expiresAt: past }, now)).toMatchObject({
      label: "Expired",
      edit: true,
      renew: true,
      sold: false,
      remove: true,
      line: "Ended 10 Dec 2026. Renew it for 30 more days.",
    });
    expect(myListingView({ status: "pending_review", expiresAt: later }, now)).toMatchObject({
      label: "Under review",
      tone: "warning",
      edit: true,
      renew: false,
      sold: false,
      remove: true,
    });
    for (const status of ["sold", "ended", "removed"] as const) {
      const v = myListingView({ status, expiresAt: later, endedAt: past }, now);
      expect(v, status).toMatchObject({ edit: false, renew: false, sold: false, remove: false });
    }
    expect(myListingView({ status: "sold", expiresAt: later, endedAt: past }, now)).toMatchObject({
      label: "Sold",
      line: "Marked sold 10 Dec 2026",
    });
    expect(
      myListingView({ status: "removed", expiresAt: later, endedAt: past }, now),
    ).toMatchObject({ label: "Removed", tone: "danger" });
  });
});

describe("[IC-4] my listings: one from before the Market was UK only", () => {
  const NOW = Date.UTC(2026, 11, 29);
  const abroad = (status: "active" | "pending_review" | "sold", days: number) =>
    myListingView(
      { status, expiresAt: new Date(NOW + days * 86_400_000).toISOString(), currency: "SAR" },
      NOW,
    );

  it("[IC-4] says it isn't shown and offers delete only, live, expired or under review", () => {
    for (const view of [abroad("active", 5), abroad("active", -5), abroad("pending_review", 5)])
      expect(view).toEqual({
        label: "Not shown",
        tone: "closed",
        line: "Not shown: the Market is UK only",
        edit: false,
        renew: false,
        sold: false,
        remove: true,
      });
    expect(abroad("sold", 5).label).toBe("Sold");
  });
});
