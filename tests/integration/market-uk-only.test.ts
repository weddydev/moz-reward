import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { MARKET_PAGE_SIZE } from "@/lib/marketplace/feed";
import {
  LISTING_MESSAGES,
  type ListingEditInput,
  listingEditInput,
  listingInput,
} from "@/lib/marketplace/listing";
import type { Currency } from "@/lib/money";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listings, marketplaceSellers } from "@/server/db/schema";
import type { AppError } from "@/server/errors";
import { isAppError } from "@/server/errors";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { loadListingEditor, loadMyListings } from "@/server/services/listing-own";
import {
  loadListingDetail,
  loadMarketFeed,
  loadNearListings,
  loadSellerProfile,
} from "@/server/services/listing-reads";
import { revealListingNumber } from "@/server/services/listing-reveal";
import {
  createListing,
  deleteListing,
  editListing,
  LISTING_ERRORS,
  renewListing,
} from "@/server/services/listings";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * [IC-4] The Market is UK only (docs/plans/countries.md, release 2 step C, M4): nothing new in another currency or with
 * a number from abroad, and a listing from before the rule is hidden everywhere, its row unchanged.
 */
const DAY = 86_400_000;
const NW1 = { lat: 51.5352, lng: -0.1427 };
const ALL = { search: null, category: null, cursor: null };
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

async function adult() {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  const code = Array.from({ length: 12 }, () => ALPHABET.charAt(randomInt(32))).join("");
  await db().insert(marketplaceSellers).values({ userId: u.id, sellerCode: code });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }), code };
}

let clock = Date.now() - 60 * 60_000;
async function listing(sellerId: string, currency: Currency, title: string): Promise<string> {
  const id = newId();
  const sealed = sealField(fieldKeyring(), "+447700900123", listingPhoneContext(id));
  clock += 1_000;
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status: "active",
      title,
      description: "Steel frame, 56 cm.",
      pricePence: 12_000,
      currency,
      category: "sports",
      areaLabel: "NW1",
      areaDistrict: "NW1",
      areaPoint: NW1,
      sellerType: "private",
      contactPhoneEnc: sealed.ciphertext,
      contactPhoneKeyId: sealed.keyId,
      createdAt: new Date(clock),
      expiresAt: new Date(Date.now() + 30 * DAY),
    });
  return id;
}

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  const err: unknown = await run().then(
    () => null,
    (e: unknown) => e,
  );
  if (!isAppError(err)) throw new Error(`expected a refusal, got ${String(err)}`);
  return err;
}

const row = async (id: string) =>
  (await db().select().from(listings).where(eq(listings.id, id)))[0];

const FORM = {
  title: "Road bike",
  description: "Barely used.",
  pricePence: 12_000,
  category: "sports",
  area: "Leeds",
  sellerType: "private",
  phone: "07911 123456",
  photoIds: [],
  rulesAccepted: true,
} as const;

describe("[IC-4] the Market is UK only", () => {
  it.each([
    ["SA", "SAR", "050 123 4567"],
    ["IN", "INR", "+91 98765 43210"],
    ["PK", "PKR", "+92 301 2345678"],
  ] as const)(
    "[IC-4] %s: a price in %s or a number from there is refused",
    async (_c, currency, phone) => {
      const s = await adult();
      const price = await refusal(() =>
        createListing(s.scope, listingInput.parse({ ...FORM, currency, phone: "+44 7911 123456" })),
      );
      expect(price.fieldErrors).toEqual({ currency: [LISTING_MESSAGES.currency] });
      const everyCountry: readonly CountryCode[] = ["GB", "SA", "IN", "PK"];
      // Parsed as the form of that country, then with a price in pounds: only the number is from abroad.
      const foreign = {
        ...listingInput.parse({ ...FORM, currency, phone }),
        currency: "GBP" as const,
      };
      const number = await refusal(() =>
        (createListing as (...a: unknown[]) => Promise<unknown>)(
          s.scope,
          foreign,
          new Date(),
          everyCountry,
        ),
      );
      expect(number.fieldErrors).toEqual({ phone: [LISTING_MESSAGES.phone] });
    },
  );

  it("[IC-4] an existing listing abroad is gone from feed, search, near me, similar, seller page, link and reveal", async () => {
    const [s, buyer] = [await adult(), await adult()];
    const word = `Zither${String(randomInt(1e9))}`;
    const uk = await listing(s.id, "GBP", `${word} one`);
    const sar = await listing(s.id, "SAR", `${word} two`);
    const before = await row(sar);
    await bumpMarketFeed();
    for (const viewer of [null, buyer.scope, s.scope]) {
      const seen = [
        await loadMarketFeed(viewer, ALL),
        await loadMarketFeed(viewer, { ...ALL, search: word }),
        await loadNearListings(viewer, NW1, { ...ALL, search: word }),
      ].map((p) => p.cards.map((c) => c.id).filter((id) => id === uk || id === sar));
      expect(seen).toEqual([[uk], [uk], [uk]]);
      expect((await loadSellerProfile(viewer, s.code))?.listings.map((c) => c.id)).toEqual([uk]);
      const detail = await loadListingDetail(viewer, uk);
      expect(detail?.kind === "ended" ? null : detail?.similar.map((c) => c.id)).not.toContain(sar);
    }
    expect(await loadListingDetail(null, sar)).toBeNull();
    expect(await loadListingDetail(buyer.scope, sar)).toBeNull();
    expect(
      await refusal(() => revealListingNumber(buyer.scope, { listingId: sar }, { ip: "local" })),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect((await revealListingNumber(buyer.scope, { listingId: uk }, { ip: "local" })).e164).toBe(
      "+447700900123",
    );
    expect(await row(sar)).toEqual(before);
  });

  it("[IC-4] a seller with listings abroad only has no public page", async () => {
    const s = await adult();
    await listing(s.id, "PKR", "Cricket bat");
    expect(await loadSellerProfile(null, s.code)).toBeNull();
  });

  it("[IC-4] a search goes on past a whole page of hidden listings", async () => {
    const s = await adult();
    const word = `Sitar${String(randomInt(1e9))}`;
    const uk = await listing(s.id, "GBP", word);
    for (let i = 0; i <= MARKET_PAGE_SIZE; i++) await listing(s.id, "INR", word);
    const page = await loadMarketFeed(s.scope, { ...ALL, search: word });
    expect(page.cards.map((c) => c.id)).toEqual([uk]);
  });

  it("[IC-4] its owner sees it under Mine, can't edit or renew it, and can delete it", async () => {
    const s = await adult();
    const id = await listing(s.id, "SAR", "Oud");
    expect((await loadMyListings(s.scope)).map((l) => [l.id, l.currency])).toEqual([[id, "SAR"]]);
    // Their own view by link: not as a live listing.
    expect((await loadListingDetail(s.scope, id))?.kind).toBe("own");
    expect(await loadListingEditor(s.scope, id)).toBeNull();
    const before = await row(id);
    const { phone: _phone, rulesAccepted: _rules, ...rest } = FORM;
    const edit: ListingEditInput = listingEditInput.parse({
      ...rest,
      listingId: id,
      version: 1,
      rulesAccepted: true,
    });
    for (const run of [
      () => editListing(s.scope, edit),
      () => editListing(s.scope, { ...edit, currency: "SAR" }),
      () => renewListing(s.scope, id),
    ])
      expect(await refusal(run)).toMatchObject({
        code: "CONFLICT",
        message: LISTING_ERRORS.notShown,
      });
    expect(await row(id)).toEqual(before);
    expect((await deleteListing(s.scope, id)).status).toBe("ended");
  });
});
