import { randomInt } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { GET as moderationPhoto } from "@/app/api/admin/moderation/photo/route";
import { newId } from "@/lib/id";
import { listingInput } from "@/lib/marketplace/listing";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listingPhotos, uploads } from "@/server/db/schema";
import { env } from "@/server/env";
import { privateStorage } from "@/server/integrations/storage";
import { limiterKey, limiterRedis, userKey } from "@/server/security/rate-limit";
import { createListing } from "@/server/services/listings";
import { MODERATION_PHOTO_LIMIT } from "@/server/services/moderation-photo";
import { makeAdmin, makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * [P4-04] step F (plan §4.2): `GET /api/admin/moderation/photo`, a moderator's view of a held or removed listing's
 * photo streamed from the private bucket. The authz matrix proves the roles reach it (an unknown id: 404); here the
 * streamed answer itself: the variant picked, the never-cached file headers, every "one 404" case (malformed,
 * unknown, released, not on a listing, a variant outside the upload's prefix, a missing or empty object), the
 * per-moderator burst limit and Support's refusal.
 */

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const PIXEL = Buffer.from("not-really-an-image");
const origin = (): string => new URL(env().APP_URL).origin;
/** The next free photo position on each listing (a listing holds up to 10, one per position). */
const positions = new Map<string, number>();

async function listingOfNewSeller(): Promise<{ sellerId: string; listingId: string }> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  const code = Array.from(
    { length: 12 },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("");
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted) VALUES (${u.id}, ${code}, 3)`,
  );
  const made = await createListing(
    mintCustomerScope({ userId: u.id }),
    listingInput.parse({
      title: "Road bike, 54 cm",
      description: "Barely used. Collection only.",
      pricePence: 12_000,
      category: "sports",
      area: "Leeds",
      sellerType: "private",
      phone: "07911 123456",
      photoIds: [],
      rulesAccepted: true,
    }),
  );
  return { sellerId: u.id, listingId: made.listingId };
}

/** A ready listing upload with its private variants in MinIO, on `listingId` when given. */
async function photo(
  sellerId: string,
  listingId: string | null,
  o: { variants?: (id: string) => UploadVariant[]; store?: boolean } = {},
): Promise<{ id: string; variants: UploadVariant[] }> {
  const id = newId();
  const prefix = variantPrefixOf({ id, purpose: "listing", shopId: null });
  const variants = o.variants?.(id) ?? [
    { format: "webp", width: 320, height: 240, key: `${prefix}a1-320.webp` },
    { format: "webp", width: 640, height: 480, key: `${prefix}a1-640.webp` },
    { format: "webp", width: 1280, height: 960, key: `${prefix}a1-1280.webp` },
    { format: "avif", width: 640, height: 480, key: `${prefix}a1-640.avif` },
  ];
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: null,
      ownerUserId: sellerId,
      requestedBy: sellerId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: 1000,
      status: "ready",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      processedAt: new Date(),
      attachedAt: listingId ? new Date() : null,
      etag: "etag",
      variants,
    });
  if (o.store !== false)
    for (const v of variants)
      await privateStorage.put(
        v.key,
        Buffer.concat([PIXEL, Buffer.from(v.key)]),
        `image/${v.format}`,
      );
  if (listingId)
    await db()
      .insert(listingPhotos)
      .values({ listingId, uploadId: id, position: positions.get(listingId) ?? 0 });
  if (listingId) positions.set(listingId, (positions.get(listingId) ?? 0) + 1);
  return { id, variants };
}

async function admin(role: AdminScope["role"]): Promise<string> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return u.id;
}

const get = async (
  userId: string,
  uploadId: string,
  accept = "image/avif,image/webp",
): Promise<Response> =>
  runAsPrincipal(
    await loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() }),
    () =>
      moderationPhoto(
        new Request(
          `${origin()}/api/admin/moderation/photo?uploadId=${encodeURIComponent(uploadId)}`,
          { headers: { accept } },
        ),
      ),
  );

const code = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("[P4-04] step F: a moderator's streamed view of a listing photo", () => {
  it("streams the narrowest variant ≥ 640 (AVIF when accepted, else WebP), inline and never cached; an upper-case id is the same photo", async () => {
    const { sellerId, listingId } = await listingOfNewSeller();
    const p = await photo(sellerId, listingId);
    const mod = await admin("moderator");

    const avif = await get(mod, p.id);
    expect(avif.status).toBe(200);
    expect(avif.headers.get("content-type")).toBe("image/avif");
    expect(Buffer.from(await avif.arrayBuffer()).toString()).toContain("a1-640.avif");
    expect(avif.headers.get("cache-control")).toBe("private, no-store");
    expect(avif.headers.get("content-disposition")).toBe("inline");
    expect(avif.headers.get("x-content-type-options")).toBe("nosniff");
    expect(avif.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(avif.headers.get("vary")).toBe("Accept");
    expect(avif.headers.get("content-security-policy")).toBeTruthy();

    const webp = await get(mod, p.id.toUpperCase(), "image/webp,*/*");
    expect(webp.status).toBe(200);
    expect(webp.headers.get("content-type")).toBe("image/webp");
    const body = Buffer.from(await webp.arrayBuffer());
    expect(body.toString()).toContain("a1-640.webp");
    expect(webp.headers.get("content-length")).toBe(String(body.length));

    // The admin Owner reads it too.
    expect((await get(await admin("owner"), p.id)).status).toBe(200);
  }, 60_000);

  it("a malformed, unknown, released or unattached upload is one 404, never cached", async () => {
    const { sellerId, listingId } = await listingOfNewSeller();
    const mod = await admin("moderator");
    for (const id of ["not-a-uuid", "", newId()]) {
      const res = await get(mod, id);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await code(res)).toBe("NOT_FOUND");
    }
    // Ready but on no listing (a draft's photo): not a moderation photo.
    const loose = await photo(sellerId, null);
    expect((await get(mod, loose.id)).status).toBe(404);
    // Released (the listing's retention took it): gone.
    const released = await photo(sellerId, listingId);
    await db().update(uploads).set({ releasedAt: new Date() }).where(eq(uploads.id, released.id));
    expect((await get(mod, released.id)).status).toBe(404);
  }, 60_000);

  it("a variant outside the upload's own prefix is never followed; a missing or empty object is a 404", async () => {
    const { sellerId, listingId } = await listingOfNewSeller();
    const mod = await admin("moderator");
    const victim = await photo(sellerId, null);
    // Every variant points at another upload's files: nothing is usable.
    const foreign = await photo(sellerId, listingId, {
      variants: () => victim.variants,
      store: false,
    });
    expect((await get(mod, foreign.id)).status).toBe(404);
    // Its own prefix, but the object isn't in the bucket (swept).
    const swept = await photo(sellerId, listingId, { store: false });
    expect((await get(mod, swept.id)).status).toBe(404);
    // An empty object.
    const empty = await photo(sellerId, listingId);
    for (const v of empty.variants) await privateStorage.put(v.key, Buffer.alloc(0), "image/webp");
    expect((await get(mod, empty.id)).status).toBe(404);
  }, 60_000);

  it("Support is refused (403) and a visitor is asked to sign in; past 300 a minute a moderator waits (429)", async () => {
    const { sellerId, listingId } = await listingOfNewSeller();
    const p = await photo(sellerId, listingId);

    const support = await get(await admin("support"), p.id);
    expect(support.status).toBe(403);
    expect(await code(support)).toBe("FORBIDDEN");
    const visitor = await runAsPrincipal(null, () =>
      moderationPhoto(new Request(`${origin()}/api/admin/moderation/photo?uploadId=${p.id}`)),
    );
    expect(visitor.status).toBe(401);

    const mod = await admin("moderator");
    const key = limiterKey(userKey("moderation-photo", mod));
    const now = Date.now();
    const members = Array.from({ length: MODERATION_PHOTO_LIMIT.max }, (_, i) => [
      now,
      `${String(now)}:${String(i)}`,
    ]).flat();
    await limiterRedis().zadd(key, ...members);
    await limiterRedis().expire(key, MODERATION_PHOTO_LIMIT.windowSec);
    try {
      const res = await get(mod, p.id);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      await limiterRedis().del(key);
    }
  }, 60_000);
});
