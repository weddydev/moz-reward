import "server-only";
/**
 * Test-only (APP_ENV=test, `/api/test/market-listings`): a seller (18+ confirmed, with a seller code) and their
 * listings, written by the owner role so status, places and times are exact (P4-01 step G E2E: the Market's grid,
 * a listing page, the seller profile, Report and Block). `photos` puts drawn photos on a listing, already processed and
 * published; uploading them and the create form go through the real pipeline in their own specs. The visitors' feed cache is bumped after the commit, as every listing change does.
 */
import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import type { Currency } from "@/lib/money";
import { publishedListingKey } from "@/lib/uploads";
import { testOwnerDb as db } from "@/server/db/client";
import {
  customerProfiles,
  listingPhotos,
  listings,
  marketplaceSellers,
  uploads,
} from "@/server/db/schema";
import { storage } from "@/server/integrations/storage";
import { writeVariants } from "@/server/jobs/images-pipeline";
import { lockUploadForJob } from "@/server/repos/uploads";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { limiterRedis } from "@/server/security/rate-limit";
import { UPLOAD_QUOTA, uploadQuotaKey } from "@/server/security/upload-quota";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { dayKeys } from "@/server/services/listing-reveal";
import { makeCustomerProfile, makeUser } from "./factories";
import { testImagePipeline } from "./image-pipeline";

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
  /** P4-03: the contact number (UK, E.164), sealed as the sell form seals it; none when left out. */
  phone?: string | undefined;
  phoneHidden?: boolean | undefined;
  /** DI-03: default GBP. */
  currency?: Currency | undefined;
  /** P5-14: how many photos it shows (1 to 5); none when left out. */
  photos?: number | undefined;
};

const PHOTO_GROUNDS = ["#8c6a3f", "#3f5d8c", "#4f7a52", "#8c3f55", "#5b4f7a"];

/** Plain-coloured photos on a listing, through the same `processImage` and file names as a seller's own. */
async function addListingPhotos(ownerId: string, listingId: string, count: number): Promise<void> {
  const { processImage } = await testImagePipeline();
  const { default: sharp } = await import("sharp");
  for (let position = 0; position < count; position++) {
    const bytes = await sharp({
      create: {
        width: 1200,
        height: 900,
        channels: 3,
        background: PHOTO_GROUNDS[position] ?? "#8c6a3f",
      },
    })
      .jpeg()
      .toBuffer();
    const processed = await processImage(bytes, "image/jpeg", "listing");
    const now = new Date();
    const id = newId();
    await db().insert(uploads).values({
      id,
      ownerUserId: ownerId,
      requestedBy: ownerId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: bytes.length,
      status: "submitted",
      etag: '"seeded"',
      submittedAt: now,
      expiresAt: now,
    });
    const row = await db().transaction((tx) => lockUploadForJob(tx, id));
    if (!row) throw new Error(`no upload ${id}`);
    const files = processed.variants.map((v) => ({ ...v, body: new Uint8Array(v.body) }));
    const variants = await writeVariants(row, files);
    for (const [i, v] of variants.entries()) {
      const file = files[i];
      if (file)
        await storage.put(
          publishedListingKey(id, v.key),
          Buffer.from(file.body),
          `image/${v.format}`,
        );
    }
    await db()
      .update(uploads)
      .set({ status: "ready", processedAt: now, attachedAt: now, variants })
      .where(eq(uploads.id, id));
    // After it: `listing_photos_guard` takes a ready upload only.
    await db().insert(listingPhotos).values({ listingId, uploadId: id, position });
  }
}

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
    const sealed = l.phone ? sealField(fieldKeyring(), l.phone, listingPhoneContext(id)) : null;
    await db()
      .insert(listings)
      .values({
        id,
        sellerId: userId,
        status,
        title: l.title,
        description: l.description ?? "Collection only. Ask for more photos.",
        pricePence: l.pricePence,
        currency: l.currency ?? "GBP",
        category: l.category,
        areaLabel: `Camden, ${district}`,
        areaDistrict: district,
        areaPoint: CENTRES[district],
        sellerType: l.business ? "business" : "private",
        businessName: l.business?.name ?? null,
        businessAddress: l.business?.address ?? null,
        contactPhoneEnc: sealed?.ciphertext ?? null,
        contactPhoneKeyId: sealed?.keyId ?? null,
        contactPhoneHidden: l.phoneHidden ?? false,
        createdAt: new Date(base + i * 1_000),
        expiresAt: new Date(Date.now() + 30 * DAY),
        endedAt: status === "active" || status === "pending_review" ? null : new Date(),
      });
    if (l.photos) await addListingPhotos(userId, id, l.photos);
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

/**
 * P4-03 E2E: the buyer has already revealed `count` other listings today (made-up ids in the day set), so the next
 * distinct reveal meets the daily limit (20) or the security check (from the 6th) without 20 real listings.
 */
export async function presetRevealsToday(userId: string, count: number): Promise<void> {
  const [key] = dayKeys(userId, "local", londonDay(new Date()));
  await limiterRedis().del(key);
  if (count > 0) await limiterRedis().sadd(key, ...Array.from({ length: count }, () => newId()));
  await limiterRedis().expire(key, 48 * 60 * 60);
}

/**
 * P4-02 E2E: today's upload quota already used (`files` of it, the byte budget untouched), so the next photo meets the
 * daily limit without 30 real uploads.
 */
export async function presetUploadQuotaToday(userId: string, files: number): Promise<void> {
  const key = uploadQuotaKey(userId, Date.now());
  await limiterRedis().del(key);
  if (files > 0) await limiterRedis().hset(key, { f: files, b: 0 });
  await limiterRedis().expire(key, UPLOAD_QUOTA.keyTtlSec);
}
