import { and, eq, sql } from "drizzle-orm";
import sharp, { type Sharp } from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as previewRoute } from "@/app/api/market/uploads/preview/route";
import { newId } from "@/lib/id";
import {
  incomingKeyOf,
  listingPreviewPath,
  listingPublicPrefixOf,
  publishedListingKey,
  variantPrefixOf,
} from "@/lib/uploads";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  type CustomerScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accountBlocks,
  jobCursors,
  listingPhotos,
  listingReveals,
  listings,
  marketplaceSellers,
  outbox,
  uploads,
  userBlocks,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { incomingStorage, privateStorage, storage } from "@/server/integrations/storage";
import { runImageJob, sweepUploads, syncListingPhotos } from "@/server/jobs/images-job";
import {
  LISTING_RESYNC_CURSOR,
  LISTING_RESYNC_FIRST_WINDOW_MS,
  LISTING_RESYNC_OVERLAP_MS,
} from "@/server/jobs/images-pipeline";
import { ENCRYPTED_FIELDS } from "@/server/jobs/reencrypt";
import { transaction } from "@/server/repos/_base";
import { type OpenPhone, readDsarData } from "@/server/repos/dsar";
import { listingPhotosToResync } from "@/server/repos/uploads";
import { openField, sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { queueListingPhotoSync } from "@/server/services/listing-photos";
import {
  ISSUE_INPUT,
  issueListingUpload,
  OPEN_UPLOADS_MAX,
  readUploadState,
  submitUpload,
  TOO_MANY_OPEN,
  UPLOAD_NOT_FOUND,
} from "@/server/services/uploads";
import { makeCustomerProfile, makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { ensureBucket } from "../support/storage";

/**
 * [P4-01] step C (plan docs/phases/P4-01-plan.md §3, §9 MUST 1/2/6/8): a customer's listing photos through the
 * P2-05 pipeline against Postgres and MinIO. Issue under the customer's scope (`incoming/listings/<id>`, at most 20 on
 * their way) → PUT → submit → the image job's customer branch (the real image thread; erased or blocked owners
 * refused) → private variants under `listing-photos/<id>/` → a public copy under `public/listings/<id>/` only while
 * an active listing names the photo → the sweep's safety net releases a photo no listing names, and its discard
 * removes every copy.
 */

const SYS = systemScope("test: listing uploads");
const cursorAt = async (): Promise<Date | null> =>
  (
    await db()
      .select({ at: jobCursors.afterAt })
      .from(jobCursors)
      .where(eq(jobCursors.name, LISTING_RESYNC_CURSOR))
  )[0]?.at ?? null;
const H = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

beforeAll(async () => {
  await ensureBucket();
});

function readable(body: Buffer | undefined): Sharp {
  sharp.unblock({ operation: ["VipsForeignLoadHeifBuffer"] });
  return sharp(body);
}

function gradient(width: number, height: number): Sharp {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i += 3) {
    const p = i / 3;
    raw[i] = (p % width) % 256;
    raw[i + 1] = Math.floor(p / width) % 256;
    raw[i + 2] = 90;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } });
}

/** A phone photo: camera EXIF, a GPS position and a copyright naming the owner. */
const phonePhoto = (): Promise<Buffer> =>
  gradient(900, 700)
    .jpeg()
    .withExif({
      IFD0: { Make: "PhoneCam", Copyright: "seller-home-secret" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "53/1 48/1 0/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "1/1 32/1 0/1",
      },
    })
    .toBuffer();

async function seller(): Promise<{ id: string; scope: CustomerScope }> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const issue = (scope: CustomerScope, body: Buffer) =>
  issueListingUpload(scope, { contentType: "image/jpeg", size: body.length });

async function put(issued: { url: string; headers: Record<string, string> }, body: Buffer) {
  const res = await fetch(issued.url, {
    method: "PUT",
    headers: issued.headers,
    body: new Uint8Array(body),
  });
  expect(res.status).toBe(200);
}

async function uploaded(scope: CustomerScope, body: Buffer): Promise<string> {
  const issued = await issue(scope, body);
  await put(issued, body);
  expect((await submitUpload(scope, issued.uploadId)).status).toBe("submitted");
  return issued.uploadId;
}

/** Uploaded and processed: a ready listing photo with real private variants. */
async function readyPhoto(scope: CustomerScope): Promise<string> {
  const id = await uploaded(scope, await gradient(320, 240).jpeg().toBuffer());
  expect(await runImageJob({ uploadId: id }, scope)).toMatchObject({ status: "ready" });
  return id;
}

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return `${err.code}: ${err.message}`;
    throw err;
  }
  return undefined;
}

const row = async (id: string) => {
  const [r] = await db().select().from(uploads).where(eq(uploads.id, id));
  if (!r) throw new Error(`no upload ${id}`);
  return r;
};

/** An active listing naming these photos, written by the owner role (step D's service does this as the seller). */
async function listingWith(sellerId: string, photoIds: readonly string[]): Promise<string> {
  const id = newId();
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status: "active",
      title: "Oak table",
      description: "Solid oak, seats four.",
      pricePence: 4500,
      category: "home_furniture",
      areaLabel: "Leeds",
      sellerType: "private",
      expiresAt: new Date(Date.now() + 30 * 24 * H),
    });
  for (const [position, uploadId] of photoIds.entries()) {
    await db().insert(listingPhotos).values({ listingId: id, uploadId, position });
    await db().update(uploads).set({ attachedAt: new Date() }).where(eq(uploads.id, uploadId));
  }
  return id;
}

const publicFiles = (uploadId: string) => storage.list(listingPublicPrefixOf({ id: uploadId }));

describe("[P4-01] listing photos: issue → PUT → submit → image job (customer scope)", () => {
  it("a customer's photo is their own row under incoming/listings/<id>, processed privately with no EXIF or GPS", async () => {
    const s = await seller();
    const body = await phonePhoto();
    const meta = await sharp(body).metadata();
    expect(meta.exif).toBeDefined(); // the fixture really carries EXIF (GPS included)
    expect(body.includes(Buffer.from("seller-home-secret"))).toBe(true);

    const issued = await issue(s.scope, body);
    const key = incomingKeyOf({ id: issued.uploadId, purpose: "listing", shopId: null });
    expect(key).toBe(`incoming/listings/${issued.uploadId}`);
    expect(new URL(issued.url).pathname.endsWith(`/${key}`)).toBe(true);
    expect(await row(issued.uploadId)).toMatchObject({
      purpose: "listing",
      shopId: null,
      ownerUserId: s.id,
      requestedBy: s.id,
      status: "issued",
    });
    await put(issued, body);
    expect(await submitUpload(s.scope, issued.uploadId)).toEqual({
      uploadId: issued.uploadId,
      status: "submitted",
      reason: null,
      previewUrl: null,
    });
    const jobs = await db()
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "images"),
          sql`${outbox.payload}->'data'->>'uploadId' = ${issued.uploadId}`,
        ),
      );
    expect(jobs.map((j) => [j.jobName, j.payload])).toEqual([
      ["process", { v: 1, data: { uploadId: issued.uploadId } }],
    ]);

    expect(await runImageJob({ uploadId: issued.uploadId }, s.scope)).toMatchObject({
      status: "ready",
      live: false,
    });
    const done = await row(issued.uploadId);
    expect(done.attachedAt).toBeNull(); // attached only beside its listing_photos row (step D)
    const variants = done.variants ?? [];
    // 640 and 1280 wide, never above the 900 px source.
    expect(variants.map((v) => `${v.format}:${String(v.width)}`).sort()).toEqual([
      "avif:640",
      "avif:900",
      "webp:640",
      "webp:900",
    ]);
    const prefix = variantPrefixOf({ id: issued.uploadId, purpose: "listing", shopId: null });
    expect(prefix).toBe(`listing-photos/${issued.uploadId}/`);
    for (const v of variants) {
      expect(v.key.startsWith(prefix)).toBe(true);
      expect(v.key).not.toContain(s.id); // no user id in any path (§9 MUST 2)
      expect(await storage.get(v.key)).toBeNull(); // never in the public bucket unpublished
      const file = await privateStorage.get(v.key);
      expect(file?.contentType).toBe(`image/${v.format}`);
      const out = await readable(file?.body).metadata();
      expect(out.exif).toBeUndefined();
      expect(out.xmp).toBeUndefined();
      expect(out.icc).toBeUndefined();
      expect(file?.body.includes(Buffer.from("seller-home-secret"))).toBe(false);
      expect(file?.body.includes(Buffer.from("PhoneCam"))).toBe(false);
    }
    expect(await incomingStorage.head(key)).toBeNull();
    expect(await publicFiles(issued.uploadId)).toEqual([]);
    // Step G2: the owner previews it through the streamed route only (never a CDN URL while it is private).
    expect(await readUploadState(s.scope, issued.uploadId)).toMatchObject({
      status: "ready",
      previewUrl: listingPreviewPath(issued.uploadId),
    });
  }, 60_000);

  it("another customer and every shop team are refused another's listing photo (cross-user)", async () => {
    const [a, b] = await Promise.all([seller(), seller()]);
    const body = await gradient(100, 100).jpeg().toBuffer();
    const issued = await issue(a.scope, body);
    await put(issued, body);
    const shop = await makeShop({ status: "active" });
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const team = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    for (const other of [b.scope, team]) {
      expect(await codeOf(() => readUploadState(other, issued.uploadId))).toBe(
        `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
      );
      expect(await codeOf(() => submitUpload(other, issued.uploadId))).toBe(
        `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
      );
    }
    expect(await row(issued.uploadId)).toMatchObject({ status: "issued" });
    // A customer never reaches a shop's upload either (the shop's own rows only).
    expect(await codeOf(() => readUploadState(a.scope, newId()))).toBe(
      `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
    );
  });

  it("a shop's upload route never takes the listing purpose (a refusal, not a CHECK failure)", () => {
    const shop = {
      shopId: newId(),
      contentType: "image/jpeg",
      size: 1000,
    };
    expect(ISSUE_INPUT.safeParse({ ...shop, purpose: "listing" }).success).toBe(false);
    expect(ISSUE_INPUT.safeParse({ ...shop, purpose: "gallery" }).success).toBe(true);
  });

  it(`a customer has at most ${String(OPEN_UPLOADS_MAX)} listing photos on their way`, async () => {
    const s = await seller();
    const other = await seller();
    const body = Buffer.alloc(10);
    for (let i = 0; i < OPEN_UPLOADS_MAX; i++) await issue(s.scope, body);
    expect(await codeOf(() => issue(s.scope, body))).toBe(`LIMIT_REACHED: ${TOO_MANY_OPEN}`);
    // Per customer: someone else is unaffected.
    expect(await codeOf(() => issue(other.scope, body))).toBeUndefined();
  });

  it("the job runs only under the uploading customer's scope; an erased or blocked owner's photo is refused unread", async () => {
    const [a, b] = await Promise.all([seller(), seller()]);
    const body = await gradient(120, 120).jpeg().toBuffer();
    const shop = await makeShop({ status: "active" });
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const team = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });

    for (const wrong of [b.scope, team]) {
      const id = await uploaded(a.scope, body);
      expect(await runImageJob({ uploadId: id }, wrong)).toEqual({
        uploadId: id,
        skipped: "scope-mismatch",
      });
      expect(await row(id)).toMatchObject({ status: "failed", reason: "scope_mismatch" });
      expect(
        await incomingStorage.head(incomingKeyOf({ id, purpose: "listing", shopId: null })),
      ).toBeNull();
    }

    for (const column of ["blockedAt", "erasedAt"] as const) {
      const s = await seller();
      const id = await uploaded(s.scope, body);
      await db()
        .update(users)
        .set({ [column]: new Date() })
        .where(eq(users.id, s.id));
      expect(await runImageJob({ uploadId: id }, s.scope)).toEqual({
        uploadId: id,
        skipped: "owner-closed",
      });
      expect(await row(id)).toMatchObject({ status: "failed", reason: "owner_closed" });
      expect(
        await incomingStorage.head(incomingKeyOf({ id, purpose: "listing", shopId: null })),
      ).toBeNull();
      expect(
        await privateStorage.list(variantPrefixOf({ id, purpose: "listing", shopId: null })),
      ).toEqual([]);
    }
  }, 60_000);
});

describe("[P4-01] listing photos: public copy only while the listing is active (plan §9 MUST 6)", () => {
  it("copies an active listing's photos to public/listings/<id>/ and removes them when it ends", async () => {
    const s = await seller();
    const [p1, p2] = [await readyPhoto(s.scope), await readyPhoto(s.scope)];
    const loose = await readyPhoto(s.scope); // ready, but no listing names it
    const listingId = await listingWith(s.id, [p1, p2]);

    // The producer side: one job naming the photos, in the caller's transaction.
    await transaction(s.scope, (tx) => queueListingPhotoSync(s.scope, tx, [p1, p2, p1]));
    const [job] = await db()
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "listing-photos"),
          sql`${outbox.payload}->'data'->'uploadIds' ? ${p1}`,
        ),
      );
    expect(job?.payload).toEqual({ v: 1, data: { uploadIds: [p1, p2] } });
    // Nothing to sync (a listing with no photos): no job at all.
    const before = await db().select({ id: outbox.id }).from(outbox);
    await transaction(s.scope, (tx) => queueListingPhotoSync(s.scope, tx, []));
    expect((await db().select({ id: outbox.id }).from(outbox)).length).toBe(before.length);

    expect(await syncListingPhotos(SYS, { uploadIds: [p1, p2, loose] })).toEqual({
      published: 2,
      withdrawn: 1,
    });
    for (const id of [p1, p2]) {
      const variants = (await row(id)).variants ?? [];
      const copies = await publicFiles(id);
      expect(copies.sort()).toEqual(variants.map((v) => publishedListingKey(id, v.key)).sort());
      for (const v of variants) {
        const pub = await storage.get(publishedListingKey(id, v.key));
        const priv = await privateStorage.get(v.key);
        expect(pub?.contentType).toBe(`image/${v.format}`);
        expect(pub?.body.equals(priv?.body ?? Buffer.alloc(0))).toBe(true);
        expect(publishedListingKey(id, v.key)).not.toContain(s.id);
      }
    }
    expect(await publicFiles(loose)).toEqual([]);
    // A repeat converges (idempotent).
    expect(await syncListingPhotos(SYS, { uploadIds: [p1] })).toEqual({
      published: 1,
      withdrawn: 0,
    });

    await db()
      .update(listings)
      .set({ status: "ended", endedAt: new Date() })
      .where(eq(listings.id, listingId));
    expect(await syncListingPhotos(SYS, { uploadIds: [p1, p2] })).toEqual({
      published: 0,
      withdrawn: 2,
    });
    for (const id of [p1, p2]) {
      expect(await publicFiles(id)).toEqual([]);
      // The private variants stay until the photo is released and swept.
      for (const v of (await row(id)).variants ?? [])
        expect(await privateStorage.get(v.key)).not.toBeNull();
    }
  }, 90_000);

  it("never publishes for a pending, expired, removed or blocked seller's listing, nor a released photo", async () => {
    const cases: {
      name: string;
      setUp: (sellerId: string, listingId: string, photo: string) => Promise<void>;
    }[] = [
      {
        name: "pending review",
        setUp: async (_s, l) => {
          await db().update(listings).set({ status: "pending_review" }).where(eq(listings.id, l));
        },
      },
      {
        name: "expired",
        setUp: async (_s, l) => {
          await db()
            .update(listings)
            .set({ expiresAt: ago(H) })
            .where(eq(listings.id, l));
        },
      },
      {
        name: "removed",
        setUp: async (_s, l) => {
          await db()
            .update(listings)
            .set({ status: "removed", endedAt: new Date() })
            .where(eq(listings.id, l));
        },
      },
      {
        name: "seller blocked",
        setUp: async (s) => {
          await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, s));
        },
      },
      {
        name: "photo released",
        setUp: async (_s, _l, p) => {
          await db().update(uploads).set({ releasedAt: new Date() }).where(eq(uploads.id, p));
        },
      },
    ];
    for (const c of cases) {
      const s = await seller();
      const photo = await readyPhoto(s.scope);
      const listingId = await listingWith(s.id, [photo]);
      expect(await syncListingPhotos(SYS, { uploadIds: [photo] }), c.name).toEqual({
        published: 1,
        withdrawn: 0,
      });
      await c.setUp(s.id, listingId, photo);
      expect(await syncListingPhotos(SYS, { uploadIds: [photo] }), c.name).toEqual({
        published: 0,
        withdrawn: 1,
      });
      expect(await publicFiles(photo), c.name).toEqual([]);
    }
  }, 120_000);

  it("an unknown id is only ever withdrawn, never copied", async () => {
    expect(await syncListingPhotos(SYS, { uploadIds: [newId()] })).toEqual({
      published: 0,
      withdrawn: 1,
    });
  });
});

describe("[P4-01] uploads sweep: listing photos (plan §9 MUST 1)", () => {
  // The tests backdate blocks and expiries; real ones are stamped now(), after the last sweep's watermark. Other files
  // in this worker's DB run sweeps too, so each test starts from "no watermark yet" (the first-sweep window).
  beforeEach(async () => {
    await db().delete(jobCursors).where(eq(jobCursors.name, LISTING_RESYNC_CURSOR));
  });

  it("releases a photo no listing has named for a day, then discards its private and public files", async () => {
    const s = await seller();
    const orphan = await readyPhoto(s.scope); // attached two days ago, its listing_photos row gone
    const fresh = await readyPhoto(s.scope); // attached an hour ago, unreferenced: not yet
    const named = await readyPhoto(s.scope); // still in a live listing: never
    const listingId = await listingWith(s.id, [orphan, named]);
    const other = await listingWith(s.id, [fresh]);
    await syncListingPhotos(SYS, { uploadIds: [orphan, named, fresh] });
    expect(await publicFiles(orphan)).not.toEqual([]);
    // A missed release: the rows go without releasing their uploads.
    await db().delete(listingPhotos).where(eq(listingPhotos.uploadId, orphan));
    await db().delete(listingPhotos).where(eq(listingPhotos.listingId, other));
    await db()
      .update(uploads)
      .set({ attachedAt: ago(48 * H) })
      .where(eq(uploads.id, orphan));
    await db()
      .update(uploads)
      .set({ attachedAt: ago(H) })
      .where(eq(uploads.id, fresh));
    await db()
      .update(uploads)
      .set({ attachedAt: ago(48 * H) })
      .where(eq(uploads.id, named));
    const orphanFiles = (await row(orphan)).variants ?? [];

    const first = await sweepUploads(SYS);
    expect(first.orphaned).toBeGreaterThanOrEqual(1);
    expect((await row(orphan)).releasedAt).not.toBeNull();
    expect(await row(orphan)).toMatchObject({ status: "ready" }); // files kept a day after release
    expect((await row(fresh)).releasedAt).toBeNull();
    expect((await row(named)).releasedAt).toBeNull();

    // A day on, the released photo is discarded: private variants and public copy both gone.
    await db()
      .update(uploads)
      .set({ releasedAt: ago(25 * H) })
      .where(eq(uploads.id, orphan));
    await sweepUploads(SYS);
    expect(await row(orphan)).toMatchObject({ status: "discarded", reason: "released" });
    for (const v of orphanFiles) expect(await privateStorage.get(v.key)).toBeNull();
    expect(await publicFiles(orphan)).toEqual([]);
    expect(await row(named)).toMatchObject({ status: "ready" });
    expect(await publicFiles(named)).not.toEqual([]);
    expect(listingId).toBeDefined();
  }, 120_000);

  it("withdraws the public copy of a listing that ran out or whose seller was blocked (no listing change needed)", async () => {
    const out = await seller();
    const outPhoto = await readyPhoto(out.scope);
    const outListing = await listingWith(out.id, [outPhoto]);
    const blocked = await seller();
    const blockedPhoto = await readyPhoto(blocked.scope);
    await listingWith(blocked.id, [blockedPhoto]);
    const live = await seller();
    const livePhoto = await readyPhoto(live.scope);
    await listingWith(live.id, [livePhoto]);
    await syncListingPhotos(SYS, { uploadIds: [outPhoto, blockedPhoto, livePhoto] });
    for (const p of [outPhoto, blockedPhoto, livePhoto])
      expect(await publicFiles(p)).not.toEqual([]);

    // Time runs out on one (still `active`), an admin blocks the other's seller: no job is written for either.
    await db()
      .update(listings)
      .set({ expiresAt: ago(H) })
      .where(eq(listings.id, outListing));
    await db()
      .update(users)
      .set({ blockedAt: ago(H) })
      .where(eq(users.id, blocked.id));
    const result = await sweepUploads(SYS);
    expect(result.withdrawn).toBeGreaterThanOrEqual(2);
    expect(await publicFiles(outPhoto)).toEqual([]);
    expect(await publicFiles(blockedPhoto)).toEqual([]);
    expect(await publicFiles(livePhoto)).not.toEqual([]);
    // The private variants stay (a renew or an unblock publishes again).
    expect(await row(outPhoto)).toMatchObject({ status: "ready", releasedAt: null });
  }, 120_000);

  it("[P4-10] resyncs from the last completed sweep's watermark: an outage past the first-sweep window is still caught (FOLLOWUPS L302)", async () => {
    const s = await seller();
    const photo = await readyPhoto(s.scope);
    const listingId = await listingWith(s.id, [photo]);
    await syncListingPhotos(SYS, { uploadIds: [photo] });
    expect(await publicFiles(photo)).not.toEqual([]);

    // The last sweep finished five days ago; the worker was down since. The listing ran out three days ago, well
    // outside the 48 h first-sweep window, and nothing wrote a job for it.
    const lastSweep = ago(5 * 24 * H);
    await sweepUploads(SYS, lastSweep);
    expect((await cursorAt())?.getTime()).toBe(lastSweep.getTime() - LISTING_RESYNC_OVERLAP_MS);
    await db()
      .update(listings)
      .set({ expiresAt: ago(3 * 24 * H) })
      .where(eq(listings.id, listingId));
    expect(3 * 24 * H).toBeGreaterThan(LISTING_RESYNC_FIRST_WINDOW_MS);

    const now = new Date();
    const back = await sweepUploads(SYS, now);
    expect(back.withdrawn).toBeGreaterThanOrEqual(1);
    expect(await publicFiles(photo)).toEqual([]);
    // The watermark moves on to this sweep (less the overlap)...
    expect((await cursorAt())?.getTime()).toBe(now.getTime() - LISTING_RESYNC_OVERLAP_MS);
    // ...so the next hourly sweep doesn't look at that listing again (one resync, not one per hour for 48 hours).
    const mark = await cursorAt();
    expect(mark).not.toBeNull();
    expect(
      await listingPhotosToResync(SYS, mark ?? now, new Date(now.getTime() + H)),
    ).not.toContain(photo);
  }, 90_000);

  it("[P5-14] a listing photo released since the last sweep is looked at once; one in use, or released before or after, is not", async () => {
    const s = await seller();
    const [inUse, released] = [await readyPhoto(s.scope), await readyPhoto(s.scope)];
    await listingWith(s.id, [inUse]);
    await db()
      .update(uploads)
      .set({ releasedAt: ago(H / 2) })
      .where(eq(uploads.id, released));
    const now = new Date();
    const due = await listingPhotosToResync(SYS, ago(H), now);
    expect(due).toContain(released);
    expect(due).not.toContain(inUse);
    expect(await listingPhotosToResync(SYS, ago(H / 4), now)).not.toContain(released);
    expect(await listingPhotosToResync(SYS, ago(2 * H), ago(H))).not.toContain(released);
  });

  it.each(["offer_banner", "logo"] as const)(
    "[P5-14] a released %s is not a listing photo: the resync leaves it alone",
    async (purpose) => {
      const shop = await makeShop();
      const id = newId();
      const at = ago(H / 2);
      await db()
        .insert(uploads)
        .values({
          id,
          shopId: shop.id,
          purpose,
          contentType: "image/png",
          size: 1_000,
          status: "ready",
          expiresAt: at,
          etag: '"e"',
          submittedAt: at,
          processedAt: at,
          releasedAt: at,
          variants: [
            { format: "webp", width: 64, height: 64, key: `public/shops/${shop.id}/${id}.webp` },
          ],
        });
      expect(await listingPhotosToResync(SYS, ago(H), new Date())).not.toContain(id);
    },
  );

  it("[P4-10] a watermark in the future (clock jump) falls back to the first-sweep window rather than skipping", async () => {
    const s = await seller();
    const photo = await readyPhoto(s.scope);
    await listingWith(s.id, [photo]);
    await syncListingPhotos(SYS, { uploadIds: [photo] });
    await db()
      .insert(jobCursors)
      .values({ name: LISTING_RESYNC_CURSOR, afterAt: new Date(Date.now() + 24 * H) }); // a day ahead
    await db()
      .update(users)
      .set({ blockedAt: ago(H) })
      .where(eq(users.id, s.id));
    expect((await sweepUploads(SYS)).withdrawn).toBeGreaterThanOrEqual(1);
    expect(await publicFiles(photo)).toEqual([]);
  }, 60_000);

  it("[P4-10] a resync that fails leaves the watermark where it was, so the next sweep tries the same rows again (A4 security review L3)", async () => {
    const s = await seller();
    const photo = await readyPhoto(s.scope);
    const listingId = await listingWith(s.id, [photo]);
    await syncListingPhotos(SYS, { uploadIds: [photo] });
    const lastSweep = ago(2 * H);
    await sweepUploads(SYS, lastSweep);
    const before = await cursorAt();
    expect(before?.getTime()).toBe(lastSweep.getTime() - LISTING_RESYNC_OVERLAP_MS);
    await db()
      .update(listings)
      .set({ expiresAt: ago(H) })
      .where(eq(listings.id, listingId));

    const down = vi.spyOn(storage, "deletePrefix").mockRejectedValue(new Error("storage down"));
    try {
      await expect(sweepUploads(SYS)).rejects.toThrow("storage down");
    } finally {
      down.mockRestore();
    }
    expect((await cursorAt())?.getTime()).toBe(before?.getTime());
    expect(await publicFiles(photo)).not.toEqual([]);

    // Storage back: the next sweep withdraws the copy from the same watermark.
    expect((await sweepUploads(SYS)).withdrawn).toBeGreaterThanOrEqual(1);
    expect(await publicFiles(photo)).toEqual([]);
  }, 90_000);

  it("[P4-04] an admin unblock republishes the seller's active listing photos within the hour (FOLLOWUPS P4-01 H1)", async () => {
    const s = await seller();
    const photo = await readyPhoto(s.scope);
    await listingWith(s.id, [photo]);
    // Blocked two hours ago: the sweep withdrew the copy, and the unblock writes no listing change.
    await db()
      .update(users)
      .set({ blockedAt: ago(2 * H) })
      .where(eq(users.id, s.id));
    await syncListingPhotos(SYS, { uploadIds: [photo] });
    expect(await publicFiles(photo)).toEqual([]);

    await db().update(users).set({ blockedAt: null }).where(eq(users.id, s.id));
    await db()
      .insert(accountBlocks)
      .values({
        userId: s.id,
        blockedAt: ago(2 * H),
        blockedBy: newId(),
        reason: "test block reason",
        unblockedAt: ago(H / 2),
        unblockedBy: newId(),
        unblockReason: "test unblock reason",
      });
    await sweepUploads(SYS);
    expect(await publicFiles(photo)).not.toEqual([]);
  }, 60_000);

  it("a listing photo never attached is discarded after a day like any unused image", async () => {
    const s = await seller();
    const id = await readyPhoto(s.scope);
    const files = (await row(id)).variants ?? [];
    await db()
      .update(uploads)
      .set({ processedAt: ago(48 * H) })
      .where(eq(uploads.id, id));
    await sweepUploads(SYS);
    expect(await row(id)).toMatchObject({ status: "discarded", reason: "unused" });
    for (const v of files) expect(await privateStorage.get(v.key)).toBeNull();
  }, 60_000);
});

describe("[P4-01] marketplace data in a customer's export and the key rotation (DSAR, P1-04)", () => {
  const openPhone: OpenPhone = (of, sealed) =>
    openField(fieldKeyring(), sealed, of.kind === "listing" ? listingPhoneContext(of.id) : "x");

  it("[P4-03] exports the customer's listings with the number opened, their seller record, blocks by display name and reveals both ways (never who)", async () => {
    const s = await seller();
    const blocked = await makeUser();
    await makeCustomerProfile(blocked.id, { fullName: "Priya Sharma-Lowe" });
    const listingId = await listingWith(s.id, [await readyPhoto(s.scope)]);
    const sealed = sealField(fieldKeyring(), "+447700900123", listingPhoneContext(listingId));
    await db()
      .update(listings)
      .set({ contactPhoneEnc: sealed.ciphertext, contactPhoneKeyId: sealed.keyId })
      .where(eq(listings.id, listingId));
    await db().insert(marketplaceSellers).values({ userId: s.id, sellerCode: "abcdefghjkmn" });
    await db().insert(userBlocks).values({ blockerId: s.id, blockedId: blocked.id });
    const other = await seller();
    const theirs = await listingWith(other.id, []);
    await db().insert(listingReveals).values({
      id: newId(),
      listingId: theirs,
      viewerId: s.id,
      sellerId: other.id,
      revealDay: "2026-12-10",
    });
    // P4-03: someone revealed the customer's own listing's number (the seller sees when, never who), and a reveal of
    // a listing purged since (C-215: the log outlives it).
    await db().insert(listingReveals).values({
      id: newId(),
      listingId,
      viewerId: other.id,
      sellerId: s.id,
      revealDay: "2026-12-10",
    });
    await db()
      .insert(listingReveals)
      .values({
        id: newId(),
        listingId: newId(),
        viewerId: s.id,
        sellerId: other.id,
        revealDay: "2026-12-09",
        createdAt: new Date(Date.now() - 2 * 86_400_000),
      });

    const data = await readDsarData(SYS, s.id, openPhone);
    expect(data.marketplace_listings).toEqual([
      expect.objectContaining({
        title: "Oak table",
        price_pence: 4500,
        area: "Leeds",
        seller_type: "private",
        contact_phone: "+447700900123",
        number_hidden: false,
        photos: 1,
        status: "active",
      }),
    ]);
    expect(data.marketplace_seller).toEqual([
      expect.objectContaining({ seller_code: "abcdefghjkmn", listings_posted: 0 }),
    ]);
    expect(data.marketplace_blocks).toEqual([
      { blocked: "Priya S.", blocked_at: expect.anything() as unknown },
    ]);
    expect(data.marketplace_reveals).toEqual([
      { listing: "A listing that has ended", revealed_at: expect.anything() as unknown },
      { listing: "Oak table", revealed_at: expect.anything() as unknown },
    ]);
    expect(data.marketplace_reveals_of_my_listings).toEqual([
      { listing: "Oak table", revealed_at: expect.anything() as unknown },
    ]);
    const json = JSON.stringify(data.marketplace_listings);
    for (const leak of [sealed.ciphertext, listingId, s.id, other.id, "Sharma-Lowe", blocked.id])
      expect(JSON.stringify(data)).not.toContain(leak);
    expect(json).not.toContain("contact_phone_enc");
  }, 60_000);

  it("the listing contact number is a registered encrypted field bound to its listing row", () => {
    const f = ENCRYPTED_FIELDS.find((x) => x.table === "listings");
    expect(f).toMatchObject({ pk: "id", enc: "contact_phone_enc", keyId: "contact_phone_key_id" });
    expect(f?.context("L1")).toBe("listings.contact_phone|L1");
  });
});

describe("[P4-01] step G2: the owner's streamed preview of a listing photo", () => {
  beforeAll(() => {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  const origin = (): string => new URL(env().APP_URL).origin;
  const asUser = (userId: string) =>
    loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });
  const preview = async (userId: string, uploadId: string, accept = "image/avif,image/webp") =>
    runAsPrincipal(await asUser(userId), () =>
      previewRoute(
        new Request(`${origin()}${listingPreviewPath(uploadId)}`, { headers: { accept } }),
      ),
    );

  it("streams the owner's ready photo (narrowest variant ≥ 640, AVIF when accepted, no EXIF), never cached", async () => {
    const s = await seller();
    const id = await readyPhoto(s.scope);
    const res = await preview(s.id, id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/avif");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const webp = await preview(s.id, id, "image/webp,*/*");
    expect(webp.headers.get("content-type")).toBe("image/webp");
    const meta = await sharp(Buffer.from(await webp.arrayBuffer())).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
  }, 60_000);

  it("another customer, a released photo, an unfinished upload and a malformed id get one 404 (cross-user)", async () => {
    const [a, b] = await Promise.all([seller(), seller()]);
    const id = await readyPhoto(a.scope);
    const other = await preview(b.id, id);
    expect(other.status).toBe(404);
    expect(((await other.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    const pending = await uploaded(a.scope, await gradient(64, 64).jpeg().toBuffer());
    expect((await preview(a.id, pending)).status).toBe(404);
    expect((await preview(a.id, "not-a-uuid")).status).toBe(404);
    await db().update(uploads).set({ releasedAt: new Date() }).where(eq(uploads.id, id));
    expect((await preview(a.id, id)).status).toBe(404);
  }, 60_000);

  it("a visitor is refused, and with the marketplace off the route is not found", async () => {
    const s = await seller();
    const id = await readyPhoto(s.scope);
    const visitor = await runAsPrincipal(null, () =>
      previewRoute(new Request(`${origin()}${listingPreviewPath(id)}`)),
    );
    expect(visitor.status).toBe(401);
    vi.stubEnv("FLAG_MARKETPLACE", "false");
    try {
      expect((await preview(s.id, id)).status).toBe(404);
    } finally {
      vi.stubEnv("FLAG_MARKETPLACE", "true");
    }
  }, 60_000);
});
