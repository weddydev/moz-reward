import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import { OFFER_MESSAGES } from "@/lib/offers/rules";
import { variantPrefixOf } from "@/lib/uploads";
import { mintShopScope, type ShopScope } from "@/server/authz/scope";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { processImageInThread } from "@/server/images/thread";
import { storage } from "@/server/integrations/storage";
import { renderBanner, runBannerJob, sweepUploads } from "@/server/jobs/images-job";
import { runBannerJobWith } from "@/server/jobs/images-pipeline";
import { transaction, withScope } from "@/server/repos/_base";
import { readUploadState, renderBannerUpload } from "@/server/services/uploads";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { ensureBucket } from "../support/storage";

/**
 * P3-04 step C: the banner builder's render, end to end against Postgres and MinIO: `renderBannerUpload` writes an
 * `issued` PNG upload and its `images:offer-banner` job in one transaction → the job renders it (the real child
 * process) and runs the normal pipeline (the real image thread) → `ready` with 640/1280 AVIF + WebP at 16:9,
 * unattached (the offer save attaches it; the sweep removes it after 24 h). Who may render: the authz matrix.
 */

beforeAll(async () => {
  await ensureBucket();
});

const SPEC: BannerSpec = BANNER_SPEC.parse({
  template: "vault",
  headline: "20% off your next visit",
  subtext: "On all drinks and pastries, all week.",
  style: "display",
  align: "left",
  colour: "gold-bright",
});

async function team(opts: { staffCanManage?: boolean } = {}) {
  const shop = await makeShop({ status: "active" });
  const [o, s] = await Promise.all([makeUser(), makeUser()]);
  await makeStaff(shop.id, o.id, "owner");
  await makeStaff(shop.id, s.id, "staff", { canManageOffers: opts.staffCanManage ?? false });
  return {
    shopId: shop.id,
    owner: mintShopScope({ userId: o.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: s.id, shopId: shop.id, role: "staff" }),
  };
}

const render = (scope: ShopScope, spec: BannerSpec = SPEC) =>
  transaction(scope, (tx) => renderBannerUpload(scope, spec, tx));

const uploadRow = async (id: string) => {
  const [r] = await db().select().from(uploads).where(eq(uploads.id, id));
  if (!r) throw new Error("no upload row");
  return r;
};

describe("[P3-04] banner render through the upload pipeline", () => {
  it("[P3-04] writes an issued PNG offer_banner upload and exactly one images:offer-banner job, in one transaction", async () => {
    const t = await team();
    const { uploadId } = await render(t.owner);
    const row = await uploadRow(uploadId);
    expect([row.status, row.purpose, row.contentType, row.requestedBy]).toEqual([
      "issued",
      "offer_banner",
      "image/png",
      t.owner.userId,
    ]);
    const jobs = await db()
      .select()
      .from(outbox)
      .where(and(eq(outbox.queue, "images"), eq(outbox.jobName, "offer-banner")));
    const mine = jobs.filter((j) => JSON.stringify(j.payload).includes(uploadId));
    expect(mine).toHaveLength(1);
    // ARCHITECTURE §6: the payload is the id only; the spec (overlay text) stays on the row.
    expect(JSON.stringify(mine[0]?.payload)).not.toContain(SPEC.headline);
    expect(row.renderSpec).toEqual(SPEC);
    expect((await readUploadState(t.owner, uploadId)).status).toBe("issued");
  });

  it("[P3-04] the job renders it and the pipeline publishes 640/1280 AVIF + WebP at 16:9, unattached; a retry is a no-op", async () => {
    const t = await team();
    const { uploadId } = await render(t.owner);
    const res = await runBannerJob({ uploadId }, t.owner);
    expect(res).toMatchObject({ uploadId, status: "ready", live: false, variants: 4 });
    const row = await uploadRow(uploadId);
    expect(row.status).toBe("ready");
    expect(row.attachedAt).toBeNull();
    expect(row.etag).toMatch(/^render-[0-9a-f]{32}$/);
    expect(row.renderSpec).toEqual(SPEC);
    expect(row.size).toBeGreaterThan(1000);
    const sizes = (row.variants ?? []).map(
      (v) => `${v.format} ${String(v.width)}x${String(v.height)}`,
    );
    expect(sizes.sort()).toEqual([
      "avif 1280x720",
      "avif 640x360",
      "webp 1280x720",
      "webp 640x360",
    ]);
    for (const v of row.variants ?? []) expect(v.key.startsWith(variantPrefixOf(row))).toBe(true);
    const webp = (row.variants ?? []).find((v) => v.format === "webp" && v.width === 640);
    const stored = webp ? await storage.get(webp.key) : null;
    expect(stored).not.toBeNull();
    if (stored) expect((await sharp(stored.body).metadata()).width).toBe(640);
    const state = await readUploadState(t.owner, uploadId);
    expect(state.status).toBe("ready");
    expect(state.previewUrl).toContain(`/${uploadId}/`);
    expect(await runBannerJob({ uploadId }, t.owner)).toEqual({
      uploadId,
      skipped: "not-submitted",
    });
  }, 60_000);

  it("[P3-04] staff the owner allowed may render; the render is the same image for the same spec", async () => {
    const t = await team({ staffCanManage: true });
    const { uploadId } = await render(t.staff);
    expect(await runBannerJob({ uploadId }, t.staff)).toMatchObject({
      status: "ready",
    });
    const [a, b] = await Promise.all([renderBanner(SPEC), renderBanner(SPEC)]);
    expect(a.equals(b)).toBe(true);
  }, 60_000);

  it("[P3-04] staff without the permission are refused before any row is written", async () => {
    const t = await team();
    const err = await render(t.staff).catch((e: unknown) => e);
    expect(isAppError(err) && err.code === "FORBIDDEN" && err.message).toBe(
      OFFER_MESSAGES.noPermission,
    );
    const rows = await db().select().from(uploads).where(eq(uploads.shopId, t.shopId));
    expect(rows).toHaveLength(0);
  });

  it("[P3-04] a job under another member's scope fails the row; a render failure is retried, the row stays open", async () => {
    const t = await team({ staffCanManage: true });
    const { uploadId } = await render(t.owner);
    expect(await runBannerJob({ uploadId }, t.staff)).toEqual({
      uploadId,
      skipped: "scope-mismatch",
    });
    expect(await uploadRow(uploadId)).toMatchObject({ status: "failed", reason: "scope_mismatch" });

    const second = await render(t.owner);
    const crash = () => Promise.reject(new Error("child crashed"));
    await expect(
      runBannerJobWith({ uploadId: second.uploadId }, t.owner, crash, processImageInThread),
    ).rejects.toThrow("child crashed");
    expect((await uploadRow(second.uploadId)).status).toBe("issued");
    expect(await runBannerJob({ uploadId: second.uploadId }, t.owner)).toMatchObject({
      status: "ready",
    });
  }, 60_000);

  it("[P3-04] an unattached render is discarded by the sweep after 24 h (files and row)", async () => {
    const t = await team();
    const { uploadId } = await render(t.owner);
    await runBannerJob({ uploadId }, t.owner);
    const row = await uploadRow(uploadId);
    const key = row.variants?.[0]?.key ?? "";
    await sweepUploads(systemScope("test: banner sweep"), new Date(Date.now() + 25 * 3600_000));
    expect(await uploadRow(uploadId)).toMatchObject({ status: "discarded", reason: "unused" });
    expect(await storage.get(key)).toBeNull();
  }, 60_000);

  it("[P3-04] the spec is written once: the web can't change it later, the CHECK keeps it to banners, a bad one fails the job", async () => {
    const t = await team();
    const { uploadId } = await render(t.owner);
    const changed = await withScope(t.owner, (q) =>
      q
        .update(uploads)
        .set({ renderSpec: { ...SPEC, headline: "Hijacked" } })
        .where(eq(uploads.id, uploadId)),
    ).catch((e: unknown) => e);
    expect((changed as { cause?: { code?: string } }).cause?.code).toBe("42501");
    const logo = await db()
      .update(uploads)
      .set({ purpose: "logo" })
      .where(eq(uploads.id, uploadId))
      .catch((e: unknown) => e);
    expect((logo as { cause?: { constraint_name?: string } }).cause?.constraint_name).toBe(
      "uploads_render_spec",
    );
    await db()
      .update(uploads)
      .set({ renderSpec: { ...SPEC, headline: "Coffee ☕" } })
      .where(eq(uploads.id, uploadId));
    expect(await runBannerJob({ uploadId }, t.owner)).toEqual({
      uploadId,
      skipped: "not-submitted",
    });
    expect(await uploadRow(uploadId)).toMatchObject({ status: "failed", reason: "bad_spec" });
  });
});
