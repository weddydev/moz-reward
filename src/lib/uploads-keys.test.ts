import { describe, expect, it } from "vitest";
import {
  incomingKeyOf,
  listingPublicPrefixOf,
  PRIVATE_PURPOSES,
  uploadShopId,
  variantPrefixOf,
} from "./uploads";

const SHOP = "0193a8f0-0000-7000-8000-000000000001";
const ID = "0193a8f0-0000-7000-8000-0000000000aa";

describe("[P4-01] upload storage keys (plan §9 MUST 2)", () => {
  it("keeps every shop purpose under its shop, as before", () => {
    expect(incomingKeyOf({ id: ID, purpose: "logo", shopId: SHOP })).toBe(`incoming/${SHOP}/${ID}`);
    expect(variantPrefixOf({ id: ID, purpose: "gallery", shopId: SHOP })).toBe(
      `public/shops/${SHOP}/${ID}/`,
    );
    expect(variantPrefixOf({ id: ID, purpose: "receipt", shopId: SHOP })).toBe(
      `receipt-photos/${SHOP}/${ID}/`,
    );
  });

  it("puts a listing photo under its upload id only (no shop, no user id), privately until published", () => {
    const ref = { id: ID, purpose: "listing" as const, shopId: null };
    expect(incomingKeyOf(ref)).toBe(`incoming/listings/${ID}`);
    expect(variantPrefixOf(ref)).toBe(`listing-photos/${ID}/`);
    expect(listingPublicPrefixOf(ref)).toBe(`public/listings/${ID}/`);
    expect(PRIVATE_PURPOSES).toContain("listing");
  });

  it("refuses a shop purpose without a shop (never guesses a path)", () => {
    expect(() => incomingKeyOf({ id: ID, purpose: "cover", shopId: null })).toThrow(/needs a shop/);
    expect(() => variantPrefixOf({ id: ID, purpose: "receipt", shopId: null })).toThrow(
      /needs a shop/,
    );
    expect(uploadShopId({ id: ID, purpose: "reward", shopId: SHOP })).toBe(SHOP);
  });
});
