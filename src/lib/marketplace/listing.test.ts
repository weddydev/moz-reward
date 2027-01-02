import { describe, expect, it } from "vitest";
import { PREMIUM_PHONE_MESSAGE } from "@/lib/shop-settings";
import {
  BUSINESS_ADDRESS_MAX,
  BUSINESS_NAME_MAX,
  contactPhoneAllowed,
  DESCRIPTION_MAX,
  LISTING_MESSAGES,
  LISTING_PHOTOS_MAX,
  listingEditInput,
  listingInput,
  listingRef,
  PRICE_MAX_PENCE,
  priceLabel,
  sellerDisplayName,
  TITLE_MAX,
} from "./listing";

const UUID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const base = {
  title: "Road bike, 54 cm",
  description: "Barely used. Collection only.",
  pricePence: 12_000,
  category: "sports",
  area: "Camden, NW1",
  sellerType: "private",
  phone: "07911 123456",
  photoIds: [UUID(1), UUID(2)],
  rulesAccepted: true,
} as const;

const parse = (over: Record<string, unknown>) => listingInput.safeParse({ ...base, ...over });
const fieldOf = (over: Record<string, unknown>): string | undefined => {
  const r = parse(over);
  return r.success ? undefined : String(r.error.issues[0]?.path[0]);
};

describe("listing fields (P4-01, PRODUCT §13)", () => {
  it("[P4-01] accepts a complete private listing, normalising the phone, area and whitespace", () => {
    const r = parse({ title: "  Road   bike ", description: " Line one\nLine two " });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data).toMatchObject({
      title: "Road bike",
      description: "Line one\nLine two",
      phone: "+447911123456",
      area: { label: "Camden, NW1", district: "NW1" },
      business: null,
    });
  });

  it("[P4-01] title is 1–70 characters, counted as characters (emoji count once)", () => {
    expect(fieldOf({ title: "x".repeat(TITLE_MAX) })).toBeUndefined();
    expect(fieldOf({ title: "x".repeat(TITLE_MAX + 1) })).toBe("title");
    expect(fieldOf({ title: "🚲".repeat(TITLE_MAX) })).toBeUndefined();
    expect(fieldOf({ title: "   " })).toBe("title");
    expect(fieldOf({ title: "x" })).toBeUndefined();
  });

  it("[P5-14] a description keeps its line breaks, at most one empty line, and no stray spaces", () => {
    const saved = (description: string) => parse({ description }).data?.description;
    expect(saved("One\r\ntwo\rthree\nfour")).toBe("One\ntwo\nthree\nfour");
    expect(saved("  One \t  two  \n  three  ")).toBe("One two\nthree");
    expect(saved("One\n\n\n \n\ntwo")).toBe("One\n\ntwo");
    expect(saved("\n\n One \n\n")).toBe("One");
    // An accent typed as its own character is stored as one letter, so search finds the word.
    expect(saved("Cafe\u0301 table")).toBe("Caf\u00e9 table");
  });

  it("[P4-01] description is 1–1,000 characters", () => {
    expect(fieldOf({ description: "y".repeat(DESCRIPTION_MAX) })).toBeUndefined();
    expect(fieldOf({ description: "y".repeat(DESCRIPTION_MAX + 1) })).toBe("description");
    expect(fieldOf({ description: "" })).toBe("description");
  });

  it("[P4-01] an oversized raw text is refused before it is normalised (bounded work; review L9)", () => {
    // Whitespace would collapse to a valid length, but the raw string is over 4× the limit.
    expect(fieldOf({ title: `a${" ".repeat(TITLE_MAX * 4)}` })).toBe("title");
    expect(fieldOf({ description: `b${" ".repeat(DESCRIPTION_MAX * 4)}` })).toBe("description");
    expect(fieldOf({ title: `a${" ".repeat(TITLE_MAX * 2)}b` })).toBeUndefined();
  });

  it("[P4-01] refuses control characters but keeps RTL text, emoji and markup as plain text", () => {
    expect(fieldOf({ title: "bad\u0000title" })).toBe("title");
    expect(fieldOf({ description: "tab\u0007bell" })).toBe("description");
    expect(fieldOf({ title: "bidi\u202espoof" })).toBe("title");
    expect(fieldOf({ title: "zero\u200bwidth" })).toBe("title");
    expect(fieldOf({ businessName: "Bike\ufeffHub", sellerType: "business" })).toBe("businessName");
    expect(fieldOf({ title: "family 👨‍👩‍👧" })).toBeUndefined();
    expect(fieldOf({ title: "<script>alert(1)</script>" })).toBeUndefined();
    expect(fieldOf({ title: "دراجة هوائية 🚲" })).toBeUndefined();
  });

  it("[P4-01] price is whole pence from 0 (Free) to the cap; negative or fractional refused", () => {
    expect(fieldOf({ pricePence: 0 })).toBeUndefined();
    expect(fieldOf({ pricePence: PRICE_MAX_PENCE })).toBeUndefined();
    expect(fieldOf({ pricePence: PRICE_MAX_PENCE + 1 })).toBe("pricePence");
    expect(fieldOf({ pricePence: -1 })).toBe("pricePence");
    expect(fieldOf({ pricePence: 10.5 })).toBe("pricePence");
    expect(fieldOf({ pricePence: "100" })).toBe("pricePence");
  });

  it("[P4-01] up to 5 distinct photos; a 6th or a repeated id is refused", () => {
    const ids = Array.from({ length: LISTING_PHOTOS_MAX + 1 }, (_, i) => UUID(i + 1));
    expect(fieldOf({ photoIds: ids.slice(0, LISTING_PHOTOS_MAX) })).toBeUndefined();
    expect(fieldOf({ photoIds: [] })).toBeUndefined();
    expect(fieldOf({ photoIds: ids })).toBe("photoIds");
    expect(fieldOf({ photoIds: [UUID(1), UUID(1)] })).toBe("photoIds");
    expect(fieldOf({ photoIds: ["not-a-uuid"] })).toBe("photoIds");
    // The same photo in upper and lower case is one photo, kept as the database has it.
    const id = "0193a5c0-abcd-7000-8000-00000000000f";
    expect(parse({ photoIds: [id.toUpperCase()] }).data?.photoIds).toEqual([id]);
    expect(fieldOf({ photoIds: [id, id.toUpperCase()] })).toBe("photoIds");
  });

  it("[P4-01] the Marketplace Rules box must be ticked", () => {
    expect(fieldOf({ rulesAccepted: false })).toBe("rulesAccepted");
    expect(fieldOf({ rulesAccepted: undefined })).toBe("rulesAccepted");
  });

  it("[P4-01] the area must be a town or district (full postcode refused)", () => {
    expect(fieldOf({ area: "NW1 7AB" })).toBe("area");
    expect(fieldOf({ area: "12 High Street" })).toBe("area");
  });

  it("[P5-14] an outsized area or phone is refused with the usual message; padding still folds (C-231)", () => {
    const messages = (over: Record<string, unknown>) =>
      parse(over).error?.issues.map((i) => i.message);
    expect(messages({ area: "a".repeat(5000) })).toEqual([
      "Keep it to 40 characters: a town or postcode district, like Camden or NW1.",
    ]);
    expect(messages({ phone: "0".repeat(5000) })).toEqual([LISTING_MESSAGES.phone]);
    expect(fieldOf({ area: `${" ".repeat(60)}Camden${" ".repeat(60)}` })).toBeUndefined();
  });

  it("[P4-01] the contact number must be a UK number", () => {
    expect(fieldOf({ phone: "020 7946 0018" })).toBeUndefined();
    expect(fieldOf({ phone: "12345" })).toBe("phone");
    expect(fieldOf({ phone: "+1 202 555 0143" })).toBe("phone");
  });

  it("[P5-14] a number from another of our countries needs its code; a local one reads as the listing's", () => {
    const phone = (typed: string, over: Record<string, unknown> = {}) =>
      parse({ phone: typed, ...over }).data?.phone;
    for (const typed of ["+91 62000 12345", " +91 62000 12345", "0091 62000 12345"])
      expect(phone(typed), typed).toBe("+916200012345");
    // The same Indian number without its code is no UK number, and isn't guessed to be Indian.
    for (const typed of ["62000 12345", "6200012345"]) expect(phone(typed), typed).toBeUndefined();
    const inRupees = { currency: "INR", area: "Andheri West" };
    expect(phone("62000 12345", inRupees)).toBe("+916200012345");
    expect(phone("+44 7911 123456", inRupees)).toBe("+447911123456");
  });

  it("[P5-14] a premium-rate number is refused in its own words, on a new listing and on an edit", () => {
    const said = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
      r.error?.issues.map((i) => [i.path[0], i.message]);
    const refused = [["phone", PREMIUM_PHONE_MESSAGE]];
    for (const phone of [
      "0909 879 0000",
      "+44 909 879 0000",
      "070 1234 5678",
      "+44 70 1234 5678",
    ]) {
      expect(said(parse({ phone })), phone).toEqual(refused);
      const edit = { ...base, phone, listingId: UUID(7), version: 1 };
      expect(said(listingEditInput.safeParse(edit)), phone).toEqual(refused);
    }
    // Typed with its code on a listing in another currency, and another country's own.
    const inRupees = { currency: "INR", area: "Andheri West" };
    for (const phone of ["+44 909 879 0000", "1861 123 456 789"])
      expect(said(parse({ ...inRupees, phone })), phone).toEqual(refused);
    for (const phone of ["0800 123 4567", "0845 123 4567", "0871 200 0000"])
      expect(said(parse({ phone })), phone).toBeUndefined();
  });

  it("[P5-14] a contact number is allowed when any country that is on has it", () => {
    expect(contactPhoneAllowed("+916200012345", ["GB"])).toBe(false);
    expect(contactPhoneAllowed("+916200012345", ["GB", "IN"])).toBe(true);
    expect(contactPhoneAllowed("+447911123456", ["GB", "IN"])).toBe(true);
    expect(contactPhoneAllowed("+447911123456", ["SA", "IN"])).toBe(false);
    expect(contactPhoneAllowed("+447911123456", [])).toBe(false);
  });

  it("[P4-01] a Business seller needs a business name and address; a private seller sends neither", () => {
    expect(fieldOf({ sellerType: "business" })).toBe("businessName");
    expect(fieldOf({ sellerType: "business", businessName: "Bike Hub" })).toBe("businessAddress");
    const ok = parse({
      sellerType: "business",
      businessName: " Bike Hub ",
      businessAddress: "1 Camden High St, London NW1 7JR",
    });
    expect(ok.success && ok.data.business).toEqual({
      name: "Bike Hub",
      address: "1 Camden High St, London NW1 7JR",
    });
    expect(fieldOf({ businessName: "Sneaky Ltd" })).toBe("businessName");
    expect(fieldOf({ sellerType: "trader" })).toBe("sellerType");
  });

  it("[P5-14] a business name has at most 80 characters and its address 200", () => {
    const business = (name: number, address: number) =>
      fieldOf({
        sellerType: "business",
        businessName: "n".repeat(name),
        businessAddress: "a".repeat(address),
      });
    expect(business(BUSINESS_NAME_MAX, BUSINESS_ADDRESS_MAX)).toBeUndefined();
    expect(business(BUSINESS_NAME_MAX + 1, BUSINESS_ADDRESS_MAX)).toBe("businessName");
    expect(business(BUSINESS_NAME_MAX, BUSINESS_ADDRESS_MAX + 1)).toBe("businessAddress");
  });

  it("[P4-01] refuses unknown fields", () => {
    expect(parse({ sellerId: UUID(9) }).success).toBe(false);
  });

  it("[P4-01] price label: 0 is Free, else whole pounds or pounds and pence", () => {
    expect(priceLabel(0)).toBe("Free");
    expect(priceLabel(12_000)).toBe("£120");
    expect(priceLabel(1_250)).toBe("£12.50");
    expect(priceLabel(123_456_7)).toBe("£12,345.67");
  });

  it("[P4-01] seller name: first name + initial, or the business name; never the surname", () => {
    expect(sellerDisplayName({ fullName: "Ayesha Khan", businessName: null })).toBe("Ayesha K.");
    expect(sellerDisplayName({ fullName: "  ayesha  van der berg ", businessName: null })).toBe(
      "Ayesha V.",
    );
    expect(sellerDisplayName({ fullName: "Cher", businessName: null })).toBe("Cher");
    expect(sellerDisplayName({ fullName: "Ayesha Khan", businessName: "Bike Hub" })).toBe(
      "Bike Hub",
    );
  });
});

describe("listing edit and reference inputs (P4-01 step D)", () => {
  const edit = (over: Record<string, unknown>) =>
    listingEditInput.safeParse({ ...base, listingId: UUID(7), version: 3, ...over });

  it("[P4-01] an edit carries the listing id and the version it read, with the same field rules", () => {
    const r = edit({ listingId: UUID(7).toUpperCase() });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data).toMatchObject({ listingId: UUID(7), version: 3, phone: "+447911123456" });
    expect(edit({ title: "x".repeat(TITLE_MAX + 1) }).success).toBe(false);
    expect(edit({ sellerType: "business" }).success).toBe(false);
    expect(edit({ rulesAccepted: false }).success).toBe(false);
  });

  it("[P4-01] an edit may leave the contact number out (kept as sealed); a given one is still checked", () => {
    const { phone: _phone, ...noPhone } = base;
    const r = listingEditInput.safeParse({ ...noPhone, listingId: UUID(7), version: 1 });
    expect(r.success && r.data.phone).toBeUndefined();
    expect(edit({ phone: "12345" }).success).toBe(false);
  });

  it("[P4-01] the version is a positive whole number; the id a UUID; unknown fields refused", () => {
    expect(edit({ version: 0 }).success).toBe(false);
    expect(edit({ version: 1.5 }).success).toBe(false);
    expect(edit({ version: 2 ** 31 }).success).toBe(false);
    expect(edit({ listingId: "nope" }).success).toBe(false);
    expect(edit({ sellerId: UUID(9) }).success).toBe(false);
  });

  it("[P4-01] a listing reference is one lower-cased UUID and nothing else", () => {
    expect(listingRef.parse({ listingId: UUID(3).toUpperCase() })).toEqual({ listingId: UUID(3) });
    expect(listingRef.safeParse({ listingId: "x" }).success).toBe(false);
    expect(listingRef.safeParse({ listingId: UUID(3), status: "active" }).success).toBe(false);
  });
});
