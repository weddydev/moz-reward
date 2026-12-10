import "server-only";
/**
 * Test-only (APP_ENV=test, `/api/test/market-listings`): a seller (18+ confirmed, with a seller code) and their
 * listings, written by the owner role so status, places and times are exact (P4-01 step G E2E: the Market's grid,
 * a listing page, the seller profile, Report and Block). Photos and the create form go through the real pipeline in
 * their own specs. The visitors' feed cache is bumped after the commit, as every listing change does.
 */
import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/id";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, listings, marketplaceSellers } from "@/server/db/schema";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { makeCustomerProfile, makeUser } from "./factories";

const DAY = 86_400_000;
const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** Outcode centres (as postcodes.io gives them), so similar nearby has distances. */
const CENTRES = {
  NW1: { lat: 51.5352, lng: -0.1427 },
  E14: { lat: 51.505, lng: -0.0201 },
  LE1: { lat: 52.6331, lng: -1.1307 },
} as const;

export type SeedListing = {
  title: string;
  description?: string | undefined;
  pricePence: number;
  category: string;
  district?: keyof typeof CENTRES | undefined;
  status?: "active" | "pending_review" | "sold" | "ended" | undefined;
  business?: { name: string; address: string } | undefined;
};

export type SeededSeller = { sellerUserId: string; sellerCode: string; ids: string[] };

export async function seedMarketListings(input: {
  sellerName: string;
  /** An existing account (a spec's signed-in customer) instead of a new one. */
  sellerUserId?: string | undefined;
  listings: readonly SeedListing[];
}): Promise<SeededSeller> {
  let userId = input.sellerUserId;
  if (!userId) {
    const u = await makeUser();
    await makeCustomerProfile(u.id, {
      fullName: input.sellerName,
      isAdultConfirmed: true,
      adultConfirmedAt: new Date(),
    });
    userId = u.id;
  }
  const code = Array.from({ length: 12 }, () =>
    CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length)),
  ).join("");
  await db().insert(marketplaceSellers).values({ userId, sellerCode: code }).onConflictDoNothing();
  const [row] = await db()
    .select({ code: marketplaceSellers.sellerCode })
    .from(marketplaceSellers)
    .where(eq(marketplaceSellers.userId, userId));
  const ids: string[] = [];
  const base = Date.now() - input.listings.length * 1_000;
  for (const [i, l] of input.listings.entries()) {
    const id = newId();
    const status = l.status ?? "active";
    const district = l.district ?? "NW1";
    await db()
      .insert(listings)
      .values({
        id,
        sellerId: userId,
        status,
        title: l.title,
        description: l.description ?? "Collection only. Ask for more photos.",
        pricePence: l.pricePence,
        category: l.category,
        areaLabel: `Camden, ${district}`,
        areaDistrict: district,
        areaPoint: CENTRES[district],
        sellerType: l.business ? "business" : "private",
        businessName: l.business?.name ?? null,
        businessAddress: l.business?.address ?? null,
        contactPhoneEnc: null,
        contactPhoneKeyId: null,
        createdAt: new Date(base + i * 1_000),
        expiresAt: new Date(Date.now() + 30 * DAY),
        endedAt: status === "active" || status === "pending_review" ? null : new Date(),
      });
    ids.push(id);
  }
  await bumpMarketFeed();
  return { sellerUserId: userId, sellerCode: row?.code ?? code, ids };
}

/**
 * Step G2: the customer confirmed 18+ (the confirmation screen is P4-03's), so the sell form shows for a spec's
 * signed-in customer.
 */
export async function confirmMarketAdult(userId: string): Promise<void> {
  await db()
    .update(customerProfiles)
    .set({ isAdultConfirmed: true, adultConfirmedAt: new Date() })
    .where(eq(customerProfiles.userId, userId));
}
