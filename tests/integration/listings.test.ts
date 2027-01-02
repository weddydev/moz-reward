import { Writable } from "node:stream";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import { type ListingInput, listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { PREMIUM_PHONE_MESSAGE } from "@/lib/shop-settings";
import { mintCustomerScope, type CustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listingPhotos, listings, outbox, uploads, users } from "@/server/db/schema";
import { env } from "@/server/env";
import { type AppError, isAppError } from "@/server/errors";
import { createLogger, type Logger, serializeError } from "@/server/log";
import { openField } from "@/server/security/field-crypto";
import {
  fieldKeyring,
  listingPhoneContext,
  setFieldKeyringForTests,
} from "@/server/security/field-keys";
import { limiterRedis, UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import {
  DAILY_LISTINGS_USED_UP,
  secondsToLondonMidnight,
  takeDailyListing,
} from "@/server/services/listing-limits";
import {
  createListing,
  deleteListing,
  editListing,
  LISTING_ERRORS,
  mapListingError,
  markListingSold,
  renewListing,
} from "@/server/services/listings";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * [P4-01] step D (plan docs/phases/P4-01-plan.md §4, §6, §9): the listings service — create, edit, renew, mark sold,
 * delete — against the real database (moz_app under the customer's scope: RLS, `listings_guard`, `listing_admit`,
 * the photo and upload guards) and the real Redis day counter. Cross-user cases on every owner-only change.
 */

const DAY = 86_400_000;
const PHONE_DIGITS = "7911123456";

type Seller = { id: string; scope: CustomerScope };

async function seller(o: { adult?: boolean } = {}): Promise<Seller> {
  const adult = o.adult ?? true;
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const form = (over: Record<string, unknown> = {}): ListingInput =>
  listingInput.parse({
    title: "Road bike, 54 cm",
    description: "Barely used. Collection only.",
    pricePence: 12_000,
    category: "sports",
    area: "Camden, NW1",
    sellerType: "private",
    phone: "07911 123456",
    photoIds: [],
    rulesAccepted: true,
    ...over,
  });

const editForm = (listingId: string, version: number, over: Record<string, unknown> = {}) =>
  listingEditInput.parse({
    title: "Road bike, 54 cm",
    description: "Barely used. Collection only.",
    pricePence: 12_000,
    category: "sports",
    area: "Camden, NW1",
    sellerType: "private",
    photoIds: [],
    rulesAccepted: true,
    listingId,
    version,
    ...over,
  });

/** A customer's `listing` upload, written by the owner role (the worker's part). */
async function listingUpload(
  ownerUserId: string,
  o: {
    status?: "ready" | "submitted" | "rejected";
    released?: boolean;
    processedAt?: Date;
  } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "ready";
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: null,
      ownerUserId,
      requestedBy: ownerUserId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: 1000,
      status,
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      etag: "etag",
      processedAt: status === "submitted" ? null : (o.processedAt ?? new Date()),
      reason: status === "rejected" ? "animated" : null,
      variants:
        status === "ready"
          ? [{ format: "webp", width: 640, height: 480, key: `listing-photos/${id}/x-640.webp` }]
          : null,
      releasedAt: o.released ? new Date() : null,
    });
  return id;
}

/** A listing written by the owner role (no guard), e.g. history the web role can't create. */
async function seedListing(
  sellerId: string,
  o: { status?: "active" | "pending_review" | "sold" | "ended" | "removed"; expiresAt?: Date } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: "Seeded",
      description: "Seeded listing",
      pricePence: 0,
      category: "other",
      areaLabel: "Leeds",
      sellerType: "private",
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

const row = async (id: string) => {
  const [r] = await db().select().from(listings).where(eq(listings.id, id));
  return r;
};
const photosOf = async (listingId: string) =>
  (
    await db()
      .select({ uploadId: listingPhotos.uploadId, position: listingPhotos.position })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId))
      .orderBy(listingPhotos.position)
  ).map((p) => p.uploadId);
const uploadRow = async (id: string) => {
  const [u] = await db()
    .select({ attachedAt: uploads.attachedAt, releasedAt: uploads.releasedAt })
    .from(uploads)
    .where(eq(uploads.id, id));
  return u;
};
const countListings = async (sellerId: string) =>
  (await db().select({ id: listings.id }).from(listings).where(eq(listings.sellerId, sellerId)))
    .length;
const syncJobsNaming = async (uploadId: string) =>
  (
    await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "images"),
          eq(outbox.jobName, "listing-photos"),
          sql`${outbox.payload}->'data'->'uploadIds' ? ${uploadId}`,
        ),
      )
  ).length;

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

const dayKey = (userId: string, now = new Date()) =>
  `${env().REDIS_KEY_PREFIX}listings-day:${londonDay(now)}:${userId}`;
const dayCount = async (userId: string, now = new Date()) =>
  Number((await limiterRedis().get(dayKey(userId, now))) ?? "0");

afterEach(() => {
  vi.restoreAllMocks();
  setFieldKeyringForTests(undefined);
});

describe("[P4-01] create a listing", () => {
  it("a complete private listing is stored with its district centre; the first 3 ever wait for review", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    expect(made.status).toBe("pending_review");
    expect(made.version).toBe(1);
    expect(new Date(made.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    const r = await row(made.listingId);
    expect(r).toMatchObject({
      sellerId: s.id,
      title: "Road bike, 54 cm",
      areaLabel: "Camden, NW1",
      areaDistrict: "NW1",
      sellerType: "private",
      businessName: null,
      businessAddress: null,
    });
    expect(r?.areaPoint?.lat).toBeCloseTo(51.53, 1);
    expect(await dayCount(s.id)).toBe(1);
  });

  it("the contact number is sealed with the listing's own context: no plaintext digits in the row", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const r = await row(made.listingId);
    expect(r?.contactPhoneEnc).toBeTruthy();
    expect(r?.contactPhoneEnc).not.toContain(PHONE_DIGITS);
    expect(JSON.stringify(r)).not.toContain(PHONE_DIGITS);
    expect(r?.contactPhoneKeyId).toBe(fieldKeyring().current);
    const sealed = { keyId: r?.contactPhoneKeyId ?? "", ciphertext: r?.contactPhoneEnc ?? "" };
    expect(openField(fieldKeyring(), sealed, listingPhoneContext(made.listingId))).toBe(
      "+447911123456",
    );
    // Bound to its row: the same ciphertext doesn't open as another listing's number.
    expect(() => openField(fieldKeyring(), sealed, listingPhoneContext(newId()))).toThrow();
  });

  it("a town has no centre (never in near me); a Business seller's name and address are kept", async () => {
    const s = await seller();
    const town = await createListing(
      s.scope,
      form({
        area: "Leeds",
        sellerType: "business",
        businessName: "Bike Hub",
        businessAddress: "1 Briggate, Leeds",
      }),
    );
    expect(await row(town.listingId)).toMatchObject({
      areaLabel: "Leeds",
      areaDistrict: null,
      areaPoint: null,
      sellerType: "business",
      businessName: "Bike Hub",
      businessAddress: "1 Briggate, Leeds",
    });
  });

  it("the seller's 4th listing ever goes live at once; the seller row and its code are made once", async () => {
    const s = await seller();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const made = await createListing(s.scope, form());
      ids.push(made.listingId);
      await deleteListing(s.scope, made.listingId);
    }
    const fourth = await createListing(s.scope, form());
    expect(fourth.status).toBe("active");
    const [code] = (await db().execute(
      sql`SELECT seller_code, listings_posted FROM marketplace_sellers WHERE user_id = ${s.id}`,
    )) as unknown as { seller_code: string; listings_posted: number }[];
    expect(code?.seller_code).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
    expect(code?.listings_posted).toBe(4);
  });

  it("a category outside the content setting is refused before today's allowance is touched", async () => {
    const s = await seller();
    const err = await refusal(() => createListing(s.scope, form({ category: "weapons" })));
    expect(err.code).toBe("VALIDATION");
    expect(err.fieldErrors?.category).toEqual([LISTING_ERRORS.category]);
    expect(await countListings(s.id)).toBe(0);
    expect(await dayCount(s.id)).toBe(0);
  });

  it("[P5-14] a premium-rate contact number is refused by the service too, on create and on edit", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const day = await dayCount(s.id);
    for (const phone of ["+449098790000", "+447012345678"]) {
      const created = await refusal(() => createListing(s.scope, { ...form(), phone }));
      const edited = await refusal(() =>
        editListing(s.scope, { ...editForm(made.listingId, made.version), phone }),
      );
      for (const err of [created, edited]) {
        expect(err.code).toBe("VALIDATION");
        expect(err.fieldErrors?.phone).toEqual([PREMIUM_PHONE_MESSAGE]);
      }
    }
    expect(await countListings(s.id)).toBe(1);
    expect(await dayCount(s.id)).toBe(day);
  });

  it("an unknown district is refused; the postcode provider down refuses too (near me stays truthful)", async () => {
    const s = await seller();
    const unknown = await refusal(() => createListing(s.scope, form({ area: "ZZ9" })));
    expect(unknown.code).toBe("VALIDATION");
    expect(unknown.fieldErrors?.area).toEqual([LISTING_ERRORS.districtUnknown]);
    const down = await refusal(() => createListing(s.scope, form({ area: "ZZ1" })));
    expect(down).toMatchObject({ code: "UNAVAILABLE", message: LISTING_ERRORS.areaUnavailable });
    expect(await countListings(s.id)).toBe(0);
  });

  it("without 18+ confirmation the create is refused server-side; the place is given back", async () => {
    const s = await seller({ adult: false });
    const err = await refusal(() => createListing(s.scope, form()));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: LISTING_ERRORS.adult });
    expect(await countListings(s.id)).toBe(0);
    expect(await dayCount(s.id)).toBe(0);
  });

  it("an admin-blocked account can't create, edit or renew; it may still end its listing", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, s.id));
    expect(await refusal(() => createListing(s.scope, form()))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.account,
    });
    expect(
      await refusal(() => editListing(s.scope, editForm(made.listingId, 1, { title: "New" }))),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(await refusal(() => renewListing(s.scope, made.listingId))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await deleteListing(s.scope, made.listingId)).status).toBe("ended");
  });

  it("an erased account can't create", async () => {
    const s = await seller();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, s.id));
    expect(await refusal(() => createListing(s.scope, form()))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.account,
    });
  });

  it("field-crypto key missing → fails closed before anything is counted or written", async () => {
    const s = await seller();
    setFieldKeyringForTests({ current: "k-missing", ids: ["k-missing"], keys: new Map() });
    await expect(createListing(s.scope, form())).rejects.toThrow();
    expect(await countListings(s.id)).toBe(0);
    expect(await dayCount(s.id)).toBe(0);
  });
});

describe("[P4-01] create: photos", () => {
  it("the seller's own ready photos are attached in order beside their rows, and the public-copy job is written", async () => {
    const s = await seller();
    const [a, b] = [await listingUpload(s.id), await listingUpload(s.id)];
    const made = await createListing(s.scope, form({ photoIds: [b, a] }));
    expect(await photosOf(made.listingId)).toEqual([b, a]);
    expect((await uploadRow(a))?.attachedAt).not.toBeNull();
    expect((await uploadRow(b))?.attachedAt).not.toBeNull();
    expect(await syncJobsNaming(a)).toBe(1);
  });

  it("another user's upload id → FORBIDDEN: no listing, nothing attached (cross-user)", async () => {
    const [s, other] = [await seller(), await seller()];
    const mine = await listingUpload(s.id);
    const theirs = await listingUpload(other.id);
    const err = await refusal(() => createListing(s.scope, form({ photoIds: [mine, theirs] })));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: LISTING_ERRORS.photoNotYours });
    expect(await countListings(s.id)).toBe(0);
    expect((await uploadRow(mine))?.attachedAt).toBeNull();
    expect((await uploadRow(theirs))?.attachedAt).toBeNull();
    expect(await dayCount(s.id)).toBe(0);
  });

  it("a photo still processing → 'still uploading'; rejected, released or stale → 'couldn't be used'", async () => {
    const s = await seller();
    const cases: [string, string][] = [
      [await listingUpload(s.id, { status: "submitted" }), LISTING_ERRORS.photoUploading],
      [await listingUpload(s.id, { status: "rejected" }), LISTING_ERRORS.photoUnusable],
      [await listingUpload(s.id, { released: true }), LISTING_ERRORS.photoUnusable],
      [
        await listingUpload(s.id, { processedAt: new Date(Date.now() - 21 * 3_600_000) }),
        LISTING_ERRORS.photoUnusable,
      ],
    ];
    for (const [id, message] of cases) {
      const err = await refusal(() => createListing(s.scope, form({ photoIds: [id] })));
      expect(err.code).toBe("VALIDATION");
      expect(err.fieldErrors?.photoIds).toEqual([message]);
    }
    expect(await countListings(s.id)).toBe(0);
  });

  it("a photo already on another of the seller's listings is refused", async () => {
    const s = await seller();
    const p = await listingUpload(s.id);
    await createListing(s.scope, form({ photoIds: [p] }));
    const err = await refusal(() => createListing(s.scope, form({ photoIds: [p] })));
    expect(err.fieldErrors?.photoIds).toEqual([LISTING_ERRORS.photoInUse]);
    expect(await countListings(s.id)).toBe(1);
  });
});

describe("[P4-01] the 3-active and daily walls", () => {
  it("10 parallel creates by a seller with 2 active → exactly 1 succeeds; 9 get the friendly refusal, no row or photo link", async () => {
    const s = await seller();
    await seedListing(s.id);
    await seedListing(s.id);
    const photos = await Promise.all(Array.from({ length: 10 }, () => listingUpload(s.id)));
    const results = await Promise.allSettled(
      photos.map((p) => createListing(s.scope, form({ photoIds: [p] }))),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason as AppError] : []));
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(9);
    for (const err of refused)
      expect(err).toMatchObject({ code: "LIMIT_REACHED", message: LISTING_ERRORS.activeLimit });
    expect(await countListings(s.id)).toBe(3);
    const linked = await db()
      .select({ id: listingPhotos.uploadId })
      .from(listingPhotos)
      .where(inArray(listingPhotos.uploadId, photos));
    expect(linked).toHaveLength(1);
    const attached = await db()
      .select({ id: uploads.id })
      .from(uploads)
      .where(and(inArray(uploads.id, photos), sql`${uploads.attachedAt} IS NOT NULL`));
    expect(attached).toHaveLength(1);
    // The 9 refused creates gave their day places back.
    expect(await dayCount(s.id)).toBe(1);
  });

  it("the 11th create in one UK day is refused (Redis counter, London day); ended listings still count", async () => {
    const s = await seller();
    const now = new Date();
    for (let i = 0; i < 10; i++) {
      const made = await createListing(s.scope, form(), now);
      await deleteListing(s.scope, made.listingId);
    }
    const err = await refusal(() => createListing(s.scope, form(), now));
    expect(err).toMatchObject({ code: "RATE_LIMITED", message: DAILY_LISTINGS_USED_UP });
    expect(err.retryAfterSec).toBe(secondsToLondonMidnight(now));
    expect(await countListings(s.id)).toBe(10);
    expect(await dayCount(s.id, now)).toBe(10);
  });

  it("the database counts today's listings too: a lost Redis count never lets an 11th through", async () => {
    const s = await seller();
    for (let i = 0; i < 10; i++) {
      const made = await createListing(s.scope, form());
      await deleteListing(s.scope, made.listingId);
    }
    await limiterRedis().del(dayKey(s.id));
    const err = await refusal(() => createListing(s.scope, form()));
    expect(err).toMatchObject({ code: "RATE_LIMITED", message: DAILY_LISTINGS_USED_UP });
    expect(await dayCount(s.id)).toBe(0);
  });

  it("Redis unreachable → the create is refused, 503 with Retry-After, nothing written", async () => {
    const s = await seller();
    vi.spyOn(limiterRedis(), "eval").mockRejectedValue(new Error("connection refused"));
    const err = await refusal(() => createListing(s.scope, form()));
    expect(err).toMatchObject({ code: "UNAVAILABLE", status: 503 });
    expect(err.retryAfterSec).toBe(UNAVAILABLE_RETRY_SEC);
    expect(await countListings(s.id)).toBe(0);
  });

  it("a failed refund is logged and ignored (the database still counts today's rows)", async () => {
    const s = await seller({ adult: false });
    const redis = limiterRedis();
    const real = redis.eval.bind(redis);
    let calls = 0;
    vi.spyOn(redis, "eval").mockImplementation((...args: Parameters<typeof redis.eval>) => {
      calls++;
      return calls === 1 ? real(...args) : Promise.reject(new Error("gone"));
    });
    const err = await refusal(() => createListing(s.scope, form()));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: LISTING_ERRORS.adult });
    vi.restoreAllMocks();
    expect(await dayCount(s.id)).toBe(1);
  });
});

describe("[P4-01] daily count at the London day's edges (23:59:59 / 00:00:00, both DST change days)", () => {
  const edges: [string, Date, Date][] = [
    // 29 Mar 2026: clocks go forward at 01:00 GMT. 23:59:59 BST = 22:59:59Z; the next day starts at 23:00Z.
    ["spring forward", new Date("2026-03-29T22:59:59Z"), new Date("2026-03-29T23:00:00Z")],
    // 25 Oct 2026: clocks go back at 02:00 BST. 23:59:59 GMT = 23:59:59Z; the next day starts at 00:00Z.
    ["fall back", new Date("2026-10-25T23:59:59Z"), new Date("2026-10-26T00:00:00Z")],
    // An ordinary winter day, for contrast.
    ["winter", new Date("2026-12-10T23:59:59Z"), new Date("2026-12-11T00:00:00Z")],
  ];

  for (const [name, last, next] of edges)
    it(`${name}: 10 at 23:59:59, the 11th refused; the next London day starts afresh at 00:00:00`, async () => {
      const userId = newId();
      await limiterRedis().del(dayKey(userId, last), dayKey(userId, next));
      for (let i = 0; i < 10; i++) await takeDailyListing(userId, last);
      const err = await refusal(() => takeDailyListing(userId, last));
      expect(err).toMatchObject({ code: "RATE_LIMITED", message: DAILY_LISTINGS_USED_UP });
      expect(err.retryAfterSec).toBe(1);
      await expect(takeDailyListing(userId, next)).resolves.toBeDefined();
      expect(await dayCount(userId, last)).toBe(10);
      expect(await dayCount(userId, next)).toBe(1);
      const ttl = await limiterRedis().ttl(dayKey(userId, next));
      expect(ttl).toBeGreaterThan(47 * 3600);
      expect(ttl).toBeLessThanOrEqual(48 * 3600);
    });

  it("Retry-After runs to the next London midnight: 23 h on the spring-forward day, 25 h on the fall-back day", () => {
    expect(secondsToLondonMidnight(new Date("2026-03-29T00:00:00Z"))).toBe(23 * 3600);
    expect(secondsToLondonMidnight(new Date("2026-10-24T23:00:00Z"))).toBe(25 * 3600);
  });

  it("a counter reply that isn't a whole number refuses the create (fails closed)", async () => {
    vi.spyOn(limiterRedis(), "eval").mockResolvedValue("not a number");
    expect(await refusal(() => takeDailyListing(newId()))).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("a given-back place never takes the count below zero", async () => {
    const userId = newId();
    const slot = await takeDailyListing(userId);
    await slot.giveBack();
    await slot.giveBack();
    expect(await dayCount(userId)).toBe(0);
  });
});

describe("[P4-01] edit", () => {
  it("the owner's edit changes the content and raises the version; the sealed number stays when left out", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const before = await row(made.listingId);
    const edited = await editListing(
      s.scope,
      editForm(made.listingId, 1, { title: "Road bike, 56 cm", area: "Leeds", pricePence: 0 }),
    );
    expect(edited.version).toBe(2);
    const after = await row(made.listingId);
    expect(after).toMatchObject({
      title: "Road bike, 56 cm",
      areaLabel: "Leeds",
      areaDistrict: null,
      areaPoint: null,
      pricePence: 0,
      version: 2,
      contactPhoneEnc: before?.contactPhoneEnc,
    });
  });

  it("a new contact number is sealed again for this listing", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    await editListing(s.scope, editForm(made.listingId, 1, { phone: "020 7946 0018" }));
    const r = await row(made.listingId);
    expect(r?.contactPhoneEnc).not.toContain("79460018");
    expect(
      openField(
        fieldKeyring(),
        { keyId: r?.contactPhoneKeyId ?? "", ciphertext: r?.contactPhoneEnc ?? "" },
        listingPhoneContext(made.listingId),
      ),
    ).toBe("+442079460018");
  });

  it("two tabs: the stale save is refused with 'changed elsewhere, reload' and changes nothing", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    await editListing(s.scope, editForm(made.listingId, 1, { title: "Tab one" }));
    const err = await refusal(() =>
      editListing(s.scope, editForm(made.listingId, 1, { title: "Tab two" })),
    );
    expect(err).toMatchObject({ code: "CONFLICT", message: LISTING_ERRORS.stale });
    expect((await row(made.listingId))?.title).toBe("Tab one");
  });

  it("another customer's listing → NOT_FOUND and no change (cross-user); so is a random id", async () => {
    const [s, other] = [await seller(), await seller()];
    const made = await createListing(s.scope, form());
    for (const id of [made.listingId, newId()])
      expect(
        await refusal(() => editListing(other.scope, editForm(id, 1, { title: "Hijacked" }))),
      ).toMatchObject({ code: "NOT_FOUND" });
    expect((await row(made.listingId))?.title).toBe("Road bike, 54 cm");
  });

  it("photos: reordered, one removed (released at once), one added (attached); the job names all of them", async () => {
    const s = await seller();
    const [a, b, c] = [
      await listingUpload(s.id),
      await listingUpload(s.id),
      await listingUpload(s.id),
    ];
    const made = await createListing(s.scope, form({ photoIds: [a, b] }));
    await editListing(s.scope, editForm(made.listingId, 1, { photoIds: [c, a] }));
    expect(await photosOf(made.listingId)).toEqual([c, a]);
    expect((await uploadRow(b))?.releasedAt).not.toBeNull();
    expect((await uploadRow(a))?.releasedAt).toBeNull();
    expect((await uploadRow(c))?.attachedAt).not.toBeNull();
    expect(await syncJobsNaming(b)).toBe(2);
    expect(await syncJobsNaming(c)).toBe(1);
  });

  it("an edit can't take another user's photo, or a photo on another listing", async () => {
    const [s, other] = [await seller(), await seller()];
    const made = await createListing(s.scope, form());
    const theirs = await listingUpload(other.id);
    expect(
      await refusal(() =>
        editListing(s.scope, editForm(made.listingId, 1, { photoIds: [theirs] })),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect((await uploadRow(theirs))?.attachedAt).toBeNull();
    const p = await listingUpload(s.id);
    await createListing(s.scope, form({ photoIds: [p] }));
    const err = await refusal(() =>
      editListing(s.scope, editForm(made.listingId, 1, { photoIds: [p] })),
    );
    expect(err.fieldErrors?.photoIds).toEqual([LISTING_ERRORS.photoInUse]);
  });

  it("a sold, ended or removed listing can't be edited", async () => {
    const s = await seller();
    for (const status of ["sold", "ended", "removed"] as const) {
      const id = await seedListing(s.id, { status });
      expect(await refusal(() => editListing(s.scope, editForm(id, 1)))).toMatchObject({
        code: "CONFLICT",
        message: LISTING_ERRORS.closed,
      });
    }
  });

  it("edit validation runs again server-side (category, district)", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    expect(
      (await refusal(() => editListing(s.scope, editForm(made.listingId, 1, { category: "x" }))))
        .code,
    ).toBe("VALIDATION");
    expect(
      (await refusal(() => editListing(s.scope, editForm(made.listingId, 1, { area: "ZZ9" }))))
        .fieldErrors?.area,
    ).toEqual([LISTING_ERRORS.districtUnknown]);
  });
});

describe("[P4-01] renew, mark sold, delete", () => {
  it("renew sets expires_at to now + 30 days for a live listing; only the owner can renew", async () => {
    const [s, other] = [await seller(), await seller()];
    const id = await seedListing(s.id, { expiresAt: new Date(Date.now() + 2 * DAY) });
    expect(await refusal(() => renewListing(other.scope, id))).toMatchObject({ code: "NOT_FOUND" });
    const renewed = await renewListing(s.scope, id);
    const days = (new Date(renewed.expiresAt).getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    expect((await row(id))?.version).toBe(2);
  });

  it("renewing an expired listing while 3 others are active is refused by the same limit", async () => {
    const s = await seller();
    const expired = await seedListing(s.id, { expiresAt: new Date(Date.now() - DAY) });
    for (let i = 0; i < 3; i++) await seedListing(s.id);
    expect(await refusal(() => renewListing(s.scope, expired))).toMatchObject({
      code: "LIMIT_REACHED",
      message: LISTING_ERRORS.activeLimit,
    });
    expect((await row(expired))?.expiresAt.getTime()).toBeLessThan(Date.now());
  });

  it("a listing waiting for review can't be renewed or marked sold; it can be deleted", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    for (const run of [renewListing, markListingSold])
      expect(await refusal(() => run(s.scope, made.listingId))).toMatchObject({
        code: "CONFLICT",
        message: LISTING_ERRORS.notLive,
      });
    expect((await deleteListing(s.scope, made.listingId)).status).toBe("ended");
  });

  it("mark sold ends a live listing now and queues its photos' removal; other customers get NOT_FOUND", async () => {
    const [s, other] = [await seller(), await seller()];
    const id = await seedListing(s.id);
    const p = await listingUpload(s.id);
    await db().insert(listingPhotos).values({ listingId: id, uploadId: p, position: 0 });
    expect(await refusal(() => markListingSold(other.scope, id))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await row(id))?.status).toBe("active");
    const sold = await markListingSold(s.scope, id);
    expect(sold.status).toBe("sold");
    const r = await row(id);
    expect(r?.endedAt).not.toBeNull();
    expect(await syncJobsNaming(p)).toBe(1);
    expect(await photosOf(id)).toEqual([p]);
    // Sold is final: renew, sell again and edit are refused.
    expect(await refusal(() => renewListing(s.scope, id))).toMatchObject({ code: "CONFLICT" });
    expect(await refusal(() => markListingSold(s.scope, id))).toMatchObject({ code: "CONFLICT" });
  });

  it("delete ends the listing (soft; the purge removes it in 30 days); repeating it, or on a sold one, changes nothing", async () => {
    const [s, other] = [await seller(), await seller()];
    const id = await seedListing(s.id);
    expect(await refusal(() => deleteListing(other.scope, id))).toMatchObject({
      code: "NOT_FOUND",
    });
    const ended = await deleteListing(s.scope, id);
    expect(ended).toMatchObject({ status: "ended", version: 2 });
    expect(await deleteListing(s.scope, id)).toMatchObject({ status: "ended", version: 2 });
    const sold = await seedListing(s.id, { status: "sold" });
    expect((await deleteListing(s.scope, sold)).status).toBe("sold");
    const removed = await seedListing(s.id, { status: "removed" });
    expect(await refusal(() => deleteListing(s.scope, removed))).toMatchObject({
      code: "CONFLICT",
    });
    expect(await refusal(() => deleteListing(s.scope, newId()))).toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("[P4-01] the contact number never reaches a log line or an error report", () => {
  let lines: string[] = [];
  let original: Logger | undefined;
  const holder = (): { logger?: Logger | undefined } =>
    ((globalThis as { __mozLog?: { logger?: Logger | undefined } }).__mozLog ??= {});

  beforeEach(() => {
    lines = [];
    original = holder().logger;
    holder().logger = createLogger({
      level: "debug",
      destination: new Writable({
        write(chunk: Buffer, _enc, done) {
          lines.push(chunk.toString());
          done();
        },
      }),
    });
  });
  afterEach(() => {
    holder().logger = original;
  });

  it("creates, edits, a refused create and a crashed create (key missing) log no digits; the error carries none", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    await editListing(s.scope, editForm(made.listingId, 1, { phone: "07911 123456" }));
    await refusal(() => createListing(s.scope, form({ category: "weapons" })));
    vi.spyOn(limiterRedis(), "eval").mockRejectedValueOnce(new Error("down"));
    await refusal(() => createListing(s.scope, form()));
    setFieldKeyringForTests({ current: "k-missing", ids: ["k-missing"], keys: new Map() });
    let crash: unknown;
    try {
      await createListing(s.scope, form());
    } catch (err) {
      crash = err;
    }
    expect(crash).toBeInstanceOf(Error);
    // What Sentry and the action's error log would receive.
    const report = JSON.stringify(serializeError(crash)) + String(crash);
    expect(report).not.toContain(PHONE_DIGITS);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(PHONE_DIGITS);
  });
});

describe("[P4-01] the database's refusals in the form's words", () => {
  const pg = (code: string, constraint: string) => ({
    cause: { code, constraint_name: constraint },
  });

  it("each named wall maps to its message; anything else is re-thrown as it is", () => {
    expect(mapListingError(pg("23514", "listings_active_limit"))).toMatchObject({
      code: "LIMIT_REACHED",
      message: LISTING_ERRORS.activeLimit,
    });
    expect(mapListingError(pg("23514", "listings_daily_limit"))).toMatchObject({
      code: "RATE_LIMITED",
      message: DAILY_LISTINGS_USED_UP,
    });
    // The service checks these first; the database's own refusals (a race) read the same.
    expect(mapListingError(pg("42501", "listings_adult_required"))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.adult,
    });
    // P4-04 (C-218): a seller suspended between the service's check and the write.
    expect(mapListingError(pg("42501", "listings_suspended"))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.suspended,
    });
    expect(mapListingError(pg("42501", "listing_photos_upload_owner"))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.photoNotYours,
    });
    expect(mapListingError(pg("23505", "listing_photos_uploadId_unique"))).toMatchObject({
      code: "VALIDATION",
      fieldErrors: { photoIds: [LISTING_ERRORS.photoInUse] },
    });
    for (const other of [pg("23514", "listings_price"), pg("42501", "other"), new Error("x")])
      expect(mapListingError(other)).toBe(other);
  });

  it("two parallel creates naming the same photo: one wins, the other is refused with 'already on another listing'", async () => {
    const s = await seller();
    const p = await listingUpload(s.id);
    const results = await Promise.allSettled([
      createListing(s.scope, form({ photoIds: [p] })),
      createListing(s.scope, form({ photoIds: [p] })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [lost] = results.flatMap((r) => (r.status === "rejected" ? [r.reason as AppError] : []));
    expect(lost?.fieldErrors?.photoIds).toEqual([LISTING_ERRORS.photoInUse]);
    expect(await countListings(s.id)).toBe(1);
  });
});
