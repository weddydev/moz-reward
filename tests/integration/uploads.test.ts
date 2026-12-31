import { and, eq, sql } from "drizzle-orm";
import sharp, { type Sharp } from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { BANNER_SPEC } from "@/lib/offers/banner-spec";
import {
  GALLERY_MAX,
  incomingKeyOf,
  photoSrcSets,
  type UploadPurpose,
  variantPrefixOf,
} from "@/lib/uploads";
import { mintShopScope, type ShopScope, systemScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, shopGallery, shops, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { publicImageKey } from "@/server/images/cdn";
import { incomingStorage, privateStorage, storage } from "@/server/integrations/storage";
import { runImageJob, sweepUploads } from "@/server/jobs/images-job";
import { publishIn, writeVariants } from "@/server/jobs/images-pipeline";
import { transaction, withScope } from "@/server/repos/_base";
import { lockUploadForJob, markSubmitted, setShopPhoto } from "@/server/repos/uploads";
import { landingCacheKey } from "@/server/services/shop-landing";
import {
  GALLERY_FULL,
  issueUpload,
  LINK_EXPIRED,
  NOT_RECEIVED,
  OPEN_UPLOADS_MAX,
  OWNER_PHOTOS,
  readUploadState,
  renderBannerUpload,
  submitUpload,
  TOO_MANY_OPEN,
  UPLOAD_NOT_FOUND,
} from "@/server/services/uploads";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { ensureBucket } from "../support/storage";

/**
 * P2-05 upload pipeline, end to end against Postgres and MinIO: issue → browser PUT → submit (ETag pinned, one
 * outbox job, same transaction) → the images job (the real image thread) → published; plus who may do what, the
 * 0044 walls under the web role, the gallery's six places, and the hourly sweep.
 */

const SYS = systemScope("test: uploads");
const DENIED = "42501";

beforeAll(async () => {
  await ensureBucket();
});

/**
 * process.ts blocks every libvips loader but JPEG/PNG/WebP, and libvips' block list is process-wide: each image
 * thread re-applies it. The test lets the HEIF loader through just before it reads an AVIF output back.
 */
function readable(body: Buffer | undefined): Sharp {
  sharp.unblock({ operation: ["VipsForeignLoadHeifBuffer"] });
  return sharp(body);
}

async function team(): Promise<{ shopId: string; owner: ShopScope; staff: ShopScope }> {
  const [shop, owner, staffer] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
  ]);
  return {
    shopId: shop.id,
    owner: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: staffer.id, shopId: shop.id, role: "staff" }),
  };
}

/** A smooth gradient: real pixels, cheap to encode. */
function gradient(width: number, height: number): Sharp {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i += 3) {
    const p = i / 3;
    raw[i] = (p % width) % 256;
    raw[i + 1] = Math.floor(p / width) % 256;
    raw[i + 2] = 120;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } });
}

const jpegWithGps = (): Promise<Buffer> =>
  gradient(400, 300)
    .jpeg()
    .withExif({
      IFD0: { Make: "SpyCam", Copyright: "secret-owner" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" },
    })
    .toBuffer();

/** A shop's purposes (a listing photo is a customer's, tests/integration/listing-uploads.test.ts). */
type ShopPurpose = Exclude<UploadPurpose, "listing">;

async function issue(scope: ShopScope, purpose: ShopPurpose, body: Buffer, type = "image/jpeg") {
  return transaction(scope, (tx) =>
    issueUpload(
      scope,
      {
        shopId: scope.shopId,
        purpose,
        contentType: type as "image/jpeg",
        size: body.length,
      },
      tx,
    ),
  );
}

async function put(issued: { url: string; headers: Record<string, string> }, body: Buffer) {
  const res = await fetch(issued.url, {
    method: "PUT",
    headers: issued.headers,
    body: new Uint8Array(body),
  });
  expect(res.status).toBe(200);
}

/** Issue, PUT and submit: the browser's part. */
async function uploaded(
  scope: ShopScope,
  purpose: ShopPurpose,
  body: Buffer,
  type = "image/jpeg",
): Promise<string> {
  const issued = await issue(scope, purpose, body, type);
  await put(issued, body);
  expect((await submitUpload(scope, issued.uploadId)).status).toBe("submitted");
  return issued.uploadId;
}

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return `${err.code}: ${err.message}`;
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

const row = async (id: string) => {
  const [r] = await db().select().from(uploads).where(eq(uploads.id, id));
  if (!r) throw new Error(`no upload ${id}`);
  return r;
};
const shopRow = async (id: string) => {
  const [r] = await db()
    .select()
    .from(shops)
    .where(eq(shops.id, id as never));
  if (!r) throw new Error(`no shop ${id}`);
  return r;
};

describe("[P2-05] upload pipeline: issue → PUT → submit → images job", () => {
  it("an owner's logo goes live: ETag pinned, one job, every output re-encoded with no EXIF/GPS, raw object deleted", async () => {
    const t = await team();
    const body = await jpegWithGps();
    expect((await sharp(body).metadata()).exif).toBeDefined(); // the fixture really carries EXIF
    const issued = await issue(t.owner, "logo", body);
    const key = incomingKeyOf({ purpose: "logo", shopId: t.shopId, id: issued.uploadId });
    expect(new URL(issued.url).pathname.endsWith(`/${key}`)).toBe(true);
    expect(await row(issued.uploadId)).toMatchObject({
      status: "issued",
      requestedBy: t.owner.userId,
      size: body.length,
    });
    await put(issued, body);
    expect(await submitUpload(t.owner, issued.uploadId)).toEqual({
      uploadId: issued.uploadId,
      status: "submitted",
      reason: null,
      previewUrl: null,
    });
    const head = await incomingStorage.head(key);
    expect((await row(issued.uploadId)).etag).toBe(head?.etag);
    const jobs = await db()
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "images"),
          sql`${outbox.payload}->'data'->>'uploadId' = ${issued.uploadId}`,
        ),
      );
    expect(jobs.map((j) => j.payload)).toEqual([{ v: 1, data: { uploadId: issued.uploadId } }]);

    // The landing page shows the logo: a cached copy from before is dropped once the new logo is committed.
    const landingKey = cacheKey(landingCacheKey((await shopRow(t.shopId)).shopCode));
    await cacheRedis().set(landingKey, "{}", "EX", 60);
    const result = await runImageJob({ uploadId: issued.uploadId }, t.owner);
    expect(result).toMatchObject({ status: "ready", live: true });
    expect(await cacheRedis().get(landingKey)).toBeNull();
    const done = await row(issued.uploadId);
    expect(done).toMatchObject({ status: "ready" });
    expect(done.attachedAt).not.toBeNull();
    const variants = done.variants ?? [];
    // Logo widths 128/256/512, square, never above the 300 px source.
    expect(variants.map((v) => `${v.format}:${String(v.width)}`).sort()).toEqual([
      "avif:128",
      "avif:256",
      "avif:300",
      "webp:128",
      "webp:256",
      "webp:300",
    ]);
    for (const v of variants) {
      expect(v.key.startsWith(variantPrefixOf({ ...done, purpose: "logo" }))).toBe(true);
      const file = await storage.get(v.key);
      expect(file?.contentType).toBe(`image/${v.format}`);
      const meta = await readable(file?.body).metadata();
      expect(meta.format).toBe(v.format === "avif" ? "heif" : "webp");
      expect(meta.exif).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(file?.body.includes(Buffer.from("secret-owner"))).toBe(false);
    }
    const shop = await shopRow(t.shopId);
    expect(shop.logoUploadId).toBe(issued.uploadId);
    expect(shop.logoUrl).toMatch(/\/public\/shops\/.+\.webp$/);
    // P5-08 E2: the one stored URL (the largest WebP) names its set, so a page serves the size shown: each format's
    // srcset lists exactly the files the job wrote, and each one is in storage.
    const sets = photoSrcSets(shop.logoUrl ?? "");
    expect(shop.logoUrl).toMatch(/-aw_128_256_300-300\.webp$/);
    for (const format of ["avif", "webp"] as const) {
      const listed = (sets?.[format] ?? "").split(", ").map((e) => {
        const [url = "", w = ""] = e.split(" ");
        return { key: publicImageKey(url), w };
      });
      const written = variants
        .filter((v) => v.format === format)
        .sort((a, b) => a.width - b.width)
        .map((v) => ({ key: v.key, w: `${String(v.width)}w` }));
      expect(listed, format).toEqual(written);
      for (const l of listed) expect(await storage.get(l.key ?? "")).not.toBeNull();
    }
    expect(await incomingStorage.head(key)).toBeNull();
    expect(await readUploadState(t.owner, issued.uploadId)).toMatchObject({
      status: "ready",
      previewUrl: shop.logoUrl,
    });
  }, 60_000);

  it("[P5-14] a logo or cover is stored by its key, a file of this shop's own upload: anything else is refused", async () => {
    const t = await team();
    const before = await shopRow(t.shopId);
    const id = newId();
    const own = `public/shops/${t.shopId}/${id}/`;
    for (const which of ["logo", "cover"] as const)
      for (const key of [
        `public/shops/${newId()}/${id}/a-128.webp`,
        `public/shops/${t.shopId}/${newId()}/a-128.webp`,
        `public/shops/${t.shopId}/a-128.webp`,
        `public/listings/${id}/a-128.webp`,
        `receipt-photos/${t.shopId}/${id}/a-128.webp`,
        "public/x.webp",
        own,
        `${own}../a-128.webp`,
        `${own}a-128.webp?next=https://evil.example`,
        "https://evil.example/x.png",
        "//evil.example/public/x.png",
        "javascript:alert(1)",
        "private/receipts/x.webp",
        "public/../private/x.webp",
        "public/x.webp?next=https://evil.example",
        "",
      ])
        await expect(
          transaction(SYS, (tx) => setShopPhoto(tx, t.shopId, which, id, key)),
          `${which} ${key}`,
        ).rejects.toThrow(/not a public image key/);
    expect(await shopRow(t.shopId)).toEqual(before);
  });

  it("a newer logo replaces the live one (released); an older upload finishing later never does", async () => {
    const t = await team();
    const body = await gradient(200, 200).png().toBuffer();
    const first = await uploaded(t.owner, "logo", body, "image/png");
    const second = await uploaded(t.owner, "logo", body, "image/png");
    // The newer one finishes first; the older one finishes afterwards.
    await runImageJob({ uploadId: second }, t.owner);
    await runImageJob({ uploadId: first }, t.owner);
    expect((await shopRow(t.shopId)).logoUploadId).toBe(second);
    expect((await row(first)).releasedAt).not.toBeNull();
    const third = await uploaded(t.owner, "logo", body, "image/png");
    await runImageJob({ uploadId: third }, t.owner);
    expect((await shopRow(t.shopId)).logoUploadId).toBe(third);
    expect((await row(second)).releasedAt).not.toBeNull();
    expect((await row(third)).releasedAt).toBeNull();
  }, 60_000);

  it("the job refuses what the pipeline rejects, says why, deletes the raw object and keeps the live photo", async () => {
    const t = await team();
    const live = await uploaded(t.owner, "cover", await gradient(700, 400).jpeg().toBuffer());
    await runImageJob({ uploadId: live }, t.owner);
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const bad = await uploaded(t.owner, "cover", svg, "image/png");
    expect(await runImageJob({ uploadId: bad }, t.owner)).toEqual({
      uploadId: bad,
      status: "rejected",
      reason: "type_mismatch",
    });
    expect(await row(bad)).toMatchObject({
      status: "rejected",
      reason: "type_mismatch",
      variants: null,
    });
    expect(
      await incomingStorage.head(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id: bad })),
    ).toBeNull();
    expect((await shopRow(t.shopId)).coverUploadId).toBe(live);
    expect(await readUploadState(t.owner, bad)).toMatchObject({
      status: "rejected",
      reason: "type_mismatch",
      previewUrl: null,
    });
  }, 60_000);

  it("a receipt photo stays private: processed into the private bucket, no public URL, not attached by the job", async () => {
    const t = await team();
    const id = await uploaded(t.staff, "receipt", await gradient(600, 800).jpeg().toBuffer());
    expect(await runImageJob({ uploadId: id }, t.staff)).toMatchObject({
      status: "ready",
      live: false,
    });
    const done = await row(id);
    expect(done.attachedAt).toBeNull();
    for (const v of done.variants ?? []) {
      expect(v.key.startsWith(`receipt-photos/${t.shopId}/${id}/`)).toBe(true);
      expect(await privateStorage.get(v.key)).not.toBeNull();
      expect(await storage.get(v.key)).toBeNull();
    }
    expect((await readUploadState(t.staff, id)).previewUrl).toBeNull();
  }, 60_000);

  it("the job runs only under the submitting member's scope", async () => {
    const t = await team();
    const id = await uploaded(t.owner, "reward", await gradient(300, 300).jpeg().toBuffer());
    expect(await runImageJob({ uploadId: id }, t.staff)).toEqual({
      uploadId: id,
      skipped: "scope-mismatch",
    });
    expect(await row(id)).toMatchObject({ status: "failed", reason: "scope_mismatch" });
    // C-127: the refused original never outlives its row.
    expect(
      await incomingStorage.head(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id })),
    ).toBeNull();
    expect(await runImageJob({ uploadId: id }, t.owner)).toEqual({
      uploadId: id,
      skipped: "not-submitted",
    });
  }, 30_000);

  it("[P2-12] a closed shop's upload is refused before processing: no file is written, the raw object goes", async () => {
    const t = await team();
    const id = await uploaded(t.owner, "reward", await gradient(300, 300).jpeg().toBuffer());
    await db()
      .update(shops)
      .set({ status: "closed" })
      .where(eq(shops.id, t.shopId as never));
    expect(await runImageJob({ uploadId: id }, t.owner)).toEqual({
      uploadId: id,
      skipped: "shop-closed",
    });
    expect(await row(id)).toMatchObject({ status: "failed", reason: "shop_closed" });
    expect(
      await incomingStorage.head(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id })),
    ).toBeNull();
  }, 30_000);

  it("C-127: a raw original is deleted before its row is finished, so a failed delete leaves it to the stalled sweep", async () => {
    const t = await team();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const bad = await uploaded(t.owner, "cover", svg, "image/png");
    const mismatched = await uploaded(
      t.owner,
      "reward",
      await gradient(300, 300).jpeg().toBuffer(),
    );
    const del = vi
      .spyOn(incomingStorage, "delete")
      .mockRejectedValue(new Error("storage unavailable"));
    try {
      await expect(runImageJob({ uploadId: bad }, t.owner)).rejects.toThrow(/storage unavailable/);
      await expect(runImageJob({ uploadId: mismatched }, t.staff)).rejects.toThrow(
        /storage unavailable/,
      );
    } finally {
      del.mockRestore();
    }
    // Neither row is finished, so neither original is orphaned: both are still the job's (retry) or the sweep's.
    for (const id of [bad, mismatched]) {
      expect(await row(id)).toMatchObject({ status: "submitted", reason: null });
      expect(
        await incomingStorage.head(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id })),
      ).not.toBeNull();
    }
    expect(await runImageJob({ uploadId: bad }, t.owner)).toMatchObject({ status: "rejected" });
    expect(
      await incomingStorage.head(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id: bad })),
    ).toBeNull();
  }, 60_000);
});

describe("[P2-05] uploads: who may do what (service)", () => {
  it("staff upload receipt photos only; the shop's photos and the reward image are the owner's", async () => {
    const t = await team();
    const body = Buffer.alloc(100);
    for (const purpose of ["logo", "cover", "gallery", "reward"] as const)
      expect(await codeOf(() => issue(t.staff, purpose, body)), purpose).toBe(
        `FORBIDDEN: ${OWNER_PHOTOS}`,
      );
    expect((await issue(t.staff, "receipt", body)).uploadId).toBeTruthy();
    expect((await issue(t.owner, "receipt", body)).uploadId).toBeTruthy();
  });

  it("another shop's team can't read, submit or see the state of an upload (cross-shop)", async () => {
    const [t, other] = await Promise.all([team(), team()]);
    const issued = await issue(t.owner, "receipt", Buffer.alloc(10));
    // The other shop's scope with this shop's upload id: RLS hides the row.
    for (const scope of [other.owner, other.staff]) {
      expect(await codeOf(() => submitUpload(scope, issued.uploadId))).toBe(
        `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
      );
      expect(await codeOf(() => readUploadState(scope, issued.uploadId))).toBe(
        `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
      );
    }
    // Staff of the same shop never see the owner's shop photos either.
    const logo = await issue(t.owner, "logo", Buffer.alloc(10));
    expect(await codeOf(() => readUploadState(t.staff, logo.uploadId))).toBe(
      `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
    );
  });

  it("[P5-14] a teammate can't submit another member's upload: NOT_FOUND, nothing changes, the uploader's own submit works", async () => {
    const t = await team();
    const colleague = await makeUser();
    await makeStaff(t.shopId, colleague.id, "staff");
    const teammate = mintShopScope({ userId: colleague.id, shopId: t.shopId, role: "staff" });
    const jobsOf = (id: string) =>
      db()
        .select({ id: outbox.id })
        .from(outbox)
        .where(sql`${outbox.payload}->'data'->>'uploadId' = ${id}`);
    const refused = `NOT_FOUND: ${UPLOAD_NOT_FOUND}`;
    const body = await gradient(100, 100).jpeg().toBuffer();
    const issued = await issue(t.staff, "receipt", body);
    await put(issued, body);

    // The owner is refused like any other teammate, though both may read its state.
    for (const scope of [teammate, t.owner]) {
      expect(await codeOf(() => submitUpload(scope, issued.uploadId))).toBe(refused);
      expect((await readUploadState(scope, issued.uploadId)).status).toBe("issued");
      // The write refuses them too, not only the service's first read.
      expect(
        await transaction(scope, (tx) => markSubmitted(scope, issued.uploadId, '"e"', tx)),
      ).toBe(false);
    }
    expect(await row(issued.uploadId)).toMatchObject({ status: "issued", etag: null });
    expect(await jobsOf(issued.uploadId)).toEqual([]);

    expect((await submitUpload(t.staff, issued.uploadId)).status).toBe("submitted");
    expect(await jobsOf(issued.uploadId)).toHaveLength(1);
    // A submitted upload answers its uploader's repeat, and still nobody else.
    expect((await submitUpload(t.staff, issued.uploadId)).status).toBe("submitted");
    expect(await codeOf(() => submitUpload(t.owner, issued.uploadId))).toBe(refused);
    expect(await runImageJob({ uploadId: issued.uploadId }, t.staff)).not.toHaveProperty("skipped");
    expect(await row(issued.uploadId)).toMatchObject({ status: "ready" });

    // A row that names nobody is nobody's.
    const nobody = await issue(t.staff, "receipt", body);
    await put(nobody, body);
    await db().update(uploads).set({ requestedBy: null }).where(eq(uploads.id, nobody.uploadId));
    expect(await codeOf(() => submitUpload(t.staff, nobody.uploadId))).toBe(refused);
  }, 30_000);

  it("submit: refused before the PUT; a repeat answers the same state with one job; refused an hour past expiry", async () => {
    const t = await team();
    const body = await gradient(100, 100).jpeg().toBuffer();
    const issued = await issue(t.owner, "gallery", body);
    expect(await codeOf(() => submitUpload(t.owner, issued.uploadId))).toBe(
      `VALIDATION: ${NOT_RECEIVED}`,
    );
    await put(issued, body);
    await submitUpload(t.owner, issued.uploadId);
    expect((await submitUpload(t.owner, issued.uploadId)).status).toBe("submitted");
    const jobs = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(sql`${outbox.payload}->'data'->>'uploadId' = ${issued.uploadId}`);
    expect(jobs).toHaveLength(1);

    const late = await issue(t.owner, "gallery", body);
    await put(late, body);
    await db()
      .update(uploads)
      .set({ expiresAt: new Date(Date.now() - 61 * 60_000) })
      .where(eq(uploads.id, late.uploadId));
    expect(await codeOf(() => submitUpload(t.owner, late.uploadId))).toBe(
      `VALIDATION: ${LINK_EXPIRED}`,
    );
  }, 30_000);

  it(`a shop has at most ${String(OPEN_UPLOADS_MAX)} uploads on their way`, async () => {
    const t = await team();
    for (let i = 0; i < OPEN_UPLOADS_MAX; i++) await issue(t.staff, "receipt", Buffer.alloc(10));
    expect(await codeOf(() => issue(t.owner, "receipt", Buffer.alloc(10)))).toBe(
      `LIMIT_REACHED: ${TOO_MANY_OPEN}`,
    );
  });

  it.each(["upload", "banner render"] as const)(
    "[P5-14] two starts at once can't both take the shop's last place (the second an %s); another shop never waits",
    async (second) => {
      const [t, other] = await Promise.all([team(), team()]);
      const body = Buffer.alloc(10);
      for (let i = 0; i < OPEN_UPLOADS_MAX - 1; i++) await issue(t.staff, "receipt", body);
      const spec = BANNER_SPEC.parse({
        template: "vault",
        headline: "20% off",
        subtext: "All week.",
        style: "display",
        align: "left",
        colour: "gold-bright",
      });
      const start = () =>
        codeOf(() =>
          second === "upload"
            ? issue(t.owner, "receipt", body)
            : transaction(t.owner, (tx) => renderBannerUpload(t.owner, spec, tx)),
        );
      const input = { purpose: "receipt", contentType: "image/jpeg", size: 10 } as const;
      const waiting = async () => {
        const [w] = await db().execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'`,
        );
        return w?.n ?? 0;
      };

      // A start that rolls back gives its place, and the lock, back.
      await expect(
        transaction(t.staff, async (tx) => {
          await issueUpload(t.staff, { ...input, shopId: t.shopId }, tx);
          throw new Error("rolled back");
        }),
      ).rejects.toThrow("rolled back");

      let late: ReturnType<typeof start> | undefined;
      await transaction(t.staff, async (tx) => {
        await issueUpload(t.staff, { ...input, shopId: t.shopId }, tx); // the 20th, not committed yet
        late = start();
        const deadline = Date.now() + 10_000;
        while ((await waiting()) === 0) {
          if (Date.now() > deadline) throw new Error("the second start never waited for the first");
          await new Promise((r) => setTimeout(r, 25));
        }
        expect((await issue(other.owner, "receipt", body)).uploadId).toBeTruthy();
      });
      expect(await late).toBe(`LIMIT_REACHED: ${TOO_MANY_OPEN}`);
      expect(
        await db().select({ id: uploads.id }).from(uploads).where(eq(uploads.shopId, t.shopId)),
      ).toHaveLength(OPEN_UPLOADS_MAX);
    },
    30_000,
  );

  it(`the gallery holds ${String(GALLERY_MAX)}: uploads on their way count; the job refuses one when it is full`, async () => {
    const t = await team();
    const body = await gradient(120, 90).jpeg().toBuffer();
    const ids: string[] = [];
    for (let i = 0; i < GALLERY_MAX; i++) ids.push(await uploaded(t.owner, "gallery", body));
    expect(await codeOf(() => issue(t.owner, "gallery", body))).toBe(
      `LIMIT_REACHED: ${GALLERY_FULL}`,
    );
    for (const id of ids) await runImageJob({ uploadId: id }, t.owner);
    const places = await db()
      .select({ position: shopGallery.position })
      .from(shopGallery)
      .where(eq(shopGallery.shopId, t.shopId));
    expect(places.map((p) => p.position).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    // A seventh that slipped past the count (e.g. two tabs at once) is refused by the job.
    const extra = newId();
    await db()
      .insert(uploads)
      .values({
        id: extra,
        shopId: t.shopId,
        requestedBy: t.owner.userId,
        purpose: "gallery",
        contentType: "image/jpeg",
        size: body.length,
        status: "issued",
        expiresAt: new Date(Date.now() + 300_000),
      });
    await incomingStorage
      .presignPut(incomingKeyOf({ purpose: "logo", shopId: t.shopId, id: extra }), {
        contentType: "image/jpeg",
        size: body.length,
      })
      .then((p) => put(p, body));
    await submitUpload(t.owner, extra);
    expect(await runImageJob({ uploadId: extra }, t.owner)).toMatchObject({
      status: "rejected",
      reason: "gallery_full",
    });
    expect(
      await storage.get(`${variantPrefixOf({ shopId: t.shopId, id: extra, purpose: "gallery" })}x`),
    ).toBeNull();
  }, 120_000);
});

describe("[P2-05] uploads: database walls under the web role (RLS + 0044 guard)", () => {
  const asWeb = <T>(
    scope: ShopScope,
    fn: (q: Parameters<Parameters<typeof withScope>[1]>[0]) => Promise<T>,
  ) => withScope(scope, fn);

  it("the web may only issue a fresh row for its own shop in its own name, and staff only receipt photos", async () => {
    const [t, other] = await Promise.all([team(), team()]);
    const base = {
      purpose: "receipt" as const,
      contentType: "image/jpeg",
      size: 10,
      expiresAt: sql`now() + interval '5 minutes'`,
    };
    const insert = (scope: ShopScope, values: Record<string, unknown>) =>
      asWeb(scope, (q) =>
        q.insert(uploads).values({
          id: newId(),
          shopId: scope.shopId,
          requestedBy: scope.userId,
          ...base,
          ...values,
        } as unknown as typeof uploads.$inferInsert),
      );
    expect(await codeOf(() => insert(t.owner, {}))).toBeUndefined();
    for (const values of [
      { status: "ready", etag: "x", processedAt: new Date(), variants: [] },
      { expiresAt: sql`now() + interval '1 day'` },
      { expiresAt: sql`now() - interval '1 second'` },
    ])
      expect(await codeOf(() => insert(t.owner, values)), JSON.stringify(Object.keys(values))).toBe(
        DENIED,
      );
    // Another shop's row or another user's name: RLS (42501, new row violates the policy).
    expect(await codeOf(() => insert(t.owner, { shopId: other.shopId }))).toBe(DENIED);
    expect(await codeOf(() => insert(t.owner, { requestedBy: t.staff.userId }))).toBe(DENIED);
    expect(await codeOf(() => insert(t.staff, { purpose: "logo" }))).toBe(DENIED);
  });

  it("the web may submit once, attach a receipt photo once, and never write the worker's columns", async () => {
    const t = await team();
    const issued = await issue(t.staff, "receipt", Buffer.alloc(10));
    const update = (scope: ShopScope, set: Partial<typeof uploads.$inferInsert>) =>
      asWeb(scope, (q) =>
        q.update(uploads).set(set).where(eq(uploads.id, issued.uploadId)).returning(),
      );
    for (const set of [
      { status: "ready" as const, etag: "e", processedAt: new Date(), variants: [] },
      { size: 99 },
      { purpose: "logo" as const },
      { variants: [] },
      { attachedAt: new Date() }, // still issued
      { status: "submitted" as const, etag: "e", submittedAt: new Date(Date.now() - 60_000) },
    ])
      expect(await codeOf(() => update(t.staff, set)), JSON.stringify(set)).toBe(DENIED);
    expect(
      await update(t.staff, { status: "submitted", etag: '"e"', submittedAt: sql`now()` as never }),
    ).toHaveLength(1);
    expect(
      await codeOf(() =>
        update(t.staff, { status: "issued" as const, etag: null, submittedAt: null }),
      ),
    ).toBe(DENIED);
    expect(await update(t.staff, { attachedAt: sql`now()` as never })).toHaveLength(1);
    expect(await codeOf(() => update(t.staff, { attachedAt: sql`now()` as never }))).toBe(DENIED);
  });

  it("the owner may release a photo only once it is no longer the shop's; nobody deletes a row", async () => {
    const t = await team();
    const id = await uploaded(t.owner, "logo", await gradient(150, 150).jpeg().toBuffer());
    await runImageJob({ uploadId: id }, t.owner);
    const release = () =>
      asWeb(t.owner, (q) =>
        q
          .update(uploads)
          .set({ releasedAt: sql`now()` })
          .where(eq(uploads.id, id))
          .returning(),
      );
    expect(await codeOf(release)).toBe(DENIED);
    await asWeb(t.owner, (q) =>
      q
        .update(shops)
        .set({ logoUrl: null, logoUploadId: null })
        .where(eq(shops.id, t.shopId as never)),
    );
    expect(await release()).toHaveLength(1);
    expect(
      await codeOf(() => asWeb(t.owner, (q) => q.delete(uploads).where(eq(uploads.id, id)))),
    ).toBe(DENIED);
  }, 30_000);

  it("gallery rows: the web never inserts one; staff can't reorder or remove; the owner can", async () => {
    const t = await team();
    const id = await uploaded(t.owner, "gallery", await gradient(150, 150).jpeg().toBuffer());
    await runImageJob({ uploadId: id }, t.owner);
    expect(
      await codeOf(() =>
        asWeb(t.owner, (q) =>
          q
            .insert(shopGallery)
            .values({ id: newId(), shopId: t.shopId, uploadId: id, position: 1 }),
        ),
      ),
    ).toBe(DENIED);
    const move = (scope: ShopScope) =>
      asWeb(scope, (q) =>
        q.update(shopGallery).set({ position: 3 }).where(eq(shopGallery.uploadId, id)).returning(),
      );
    expect(await move(t.staff)).toHaveLength(0);
    expect(await move(t.owner)).toHaveLength(1);
    expect(
      await asWeb(t.staff, (q) =>
        q.delete(shopGallery).where(eq(shopGallery.uploadId, id)).returning(),
      ),
    ).toHaveLength(0);
    expect(
      await asWeb(t.owner, (q) =>
        q.delete(shopGallery).where(eq(shopGallery.uploadId, id)).returning(),
      ),
    ).toHaveLength(1);
  }, 30_000);

  it("a shop's logo can never point at another shop's upload (composite key)", async () => {
    const [t, other] = await Promise.all([team(), team()]);
    const theirs = await uploaded(other.owner, "logo", await gradient(64, 64).jpeg().toBuffer());
    expect(
      await codeOf(() =>
        db()
          .update(shops)
          .set({ logoUploadId: theirs })
          .where(eq(shops.id, t.shopId as never)),
      ),
    ).toBe("23503");
  }, 30_000);
});

describe("[P2-05] uploads sweep (hourly)", () => {
  const ago = (ms: number) => new Date(Date.now() - ms);
  const H = 60 * 60_000;

  it("expires abandoned uploads, fails stalled ones, discards released/unused/past-retention files; live ones stay", async () => {
    const t = await team();
    const img = await gradient(80, 80).jpeg().toBuffer();

    // Abandoned: PUT done, never submitted, URL dead over an hour.
    const abandoned = await issue(t.owner, "gallery", img);
    await put(abandoned, img);
    await db()
      .update(uploads)
      .set({ expiresAt: ago(2 * H) })
      .where(eq(uploads.id, abandoned.uploadId));

    // Stalled: submitted two hours ago, job never ran.
    const stalled = await uploaded(t.owner, "reward", img);
    await db()
      .update(uploads)
      .set({ submittedAt: ago(2 * H) })
      .where(eq(uploads.id, stalled));

    // Released two days ago (a replaced logo) and the live logo.
    const old = await uploaded(t.owner, "logo", img);
    await runImageJob({ uploadId: old }, t.owner);
    const live = await uploaded(t.owner, "logo", img);
    await runImageJob({ uploadId: live }, t.owner);
    await db()
      .update(uploads)
      .set({ releasedAt: ago(48 * H) })
      .where(eq(uploads.id, old));

    // Unused: a reward image never saved into the programme, processed two days ago.
    const unused = await uploaded(t.owner, "reward", img);
    await runImageJob({ uploadId: unused }, t.owner);
    await db()
      .update(uploads)
      .set({ processedAt: ago(48 * H) })
      .where(eq(uploads.id, unused));

    // Receipt photos: one attached 13 months ago (past retention), one attached yesterday.
    const receiptOld = await uploaded(t.staff, "receipt", img);
    const receiptNew = await uploaded(t.staff, "receipt", img);
    for (const id of [receiptOld, receiptNew]) await runImageJob({ uploadId: id }, t.staff);
    const thirteenMonths = new Date();
    thirteenMonths.setUTCMonth(thirteenMonths.getUTCMonth() - 13);
    await db()
      .update(uploads)
      .set({ attachedAt: thirteenMonths })
      .where(eq(uploads.id, receiptOld));
    await db()
      .update(uploads)
      .set({ attachedAt: ago(24 * H) })
      .where(eq(uploads.id, receiptNew));

    const files = async (id: string) => (await row(id)).variants ?? [];
    const oldFiles = await files(old);
    const receiptOldFiles = await files(receiptOld);

    const result = await sweepUploads(SYS);
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(result.stalled).toBeGreaterThanOrEqual(1);
    expect(result.discarded).toBeGreaterThanOrEqual(3);

    expect(await row(abandoned.uploadId)).toMatchObject({ status: "expired" });
    expect(
      await incomingStorage.head(
        incomingKeyOf({ purpose: "logo", shopId: t.shopId, id: abandoned.uploadId }),
      ),
    ).toBeNull();
    expect(await row(stalled)).toMatchObject({ status: "failed", reason: "stalled" });
    expect(await row(old)).toMatchObject({ status: "discarded", reason: "released" });
    for (const v of oldFiles) expect(await storage.get(v.key)).toBeNull();
    expect(await row(unused)).toMatchObject({ status: "discarded", reason: "unused" });
    expect(await row(receiptOld)).toMatchObject({ status: "discarded", reason: "retention" });
    for (const v of receiptOldFiles) expect(await privateStorage.get(v.key)).toBeNull();

    expect(await row(live)).toMatchObject({ status: "ready" });
    for (const v of await files(live)) expect(await storage.get(v.key)).not.toBeNull();
    expect(await row(receiptNew)).toMatchObject({ status: "ready" });
    expect((await shopRow(t.shopId)).logoUploadId).toBe(live);
  }, 120_000);

  it("a late job publishing while the sweep runs keeps its files: the stalled step waits for the row lock (P2-A close review M3)", async () => {
    const t = await team();
    const img = await gradient(80, 80).jpeg().toBuffer();
    const id = await uploaded(t.owner, "logo", img);
    // Submitted two hours ago: the stalled sweep picks it up while its (late) job is publishing.
    await db()
      .update(uploads)
      .set({ submittedAt: ago(2 * H) })
      .where(eq(uploads.id, id));
    const rec = await db().transaction((tx) => lockUploadForJob(tx, id));
    if (!rec) throw new Error("no upload row");
    const body = new Uint8Array(await gradient(80, 80).webp().toBuffer());
    const variants = await writeVariants(rec, [
      { format: "webp", width: 80, height: 80, hash: "late", body },
    ]);

    // The job's publish holds the row; the sweep starts and must block before it touches any file.
    let sweep: ReturnType<typeof sweepUploads> | undefined;
    await db().transaction(async (tx) => {
      expect(await publishIn(tx, rec, variants)).toMatchObject({ live: true });
      sweep = sweepUploads(SYS);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [w] = await db().execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((w?.n ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error("the sweep never waited for the row");
        await new Promise((r) => setTimeout(r, 25));
      }
    });
    await sweep;

    expect(await row(id)).toMatchObject({ status: "ready" });
    expect((await shopRow(t.shopId)).logoUploadId).toBe(id);
    for (const v of variants) expect(await storage.get(v.key)).not.toBeNull();
  }, 60_000);
});
