import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderBannerAction } from "@/features/offers/actions";
import { newId } from "@/lib/id";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import { OFFER_MESSAGES } from "@/lib/offers/rules";
import { variantPrefixOf } from "@/lib/uploads";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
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
import { ratelimitRedis } from "@/server/security/rate-limit";
import {
  issueUpload,
  LOOSE_BANNERS_MAX,
  readUploadState,
  renderBannerUpload,
  submitUpload,
  TOO_MANY_BANNERS,
  UPLOAD_NOT_FOUND,
} from "@/server/services/uploads";
import {
  makeOffer,
  makeOfferBanner,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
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
afterEach(() => {
  vi.restoreAllMocks();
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

  it("[P3-04] a saved banner no offer names any more is released after a day and gone a day later; one in use stays", async () => {
    const hour = 3600_000;
    const scope = systemScope("test: banner sweep");
    const shop = await makeShop();
    const saved = async (): Promise<string> => {
      const id = await makeOfferBanner(shop.id);
      await db()
        .update(uploads)
        .set({ attachedAt: new Date(Date.now() - 25 * hour) })
        .where(eq(uploads.id, id));
      return id;
    };
    const [used, replaced, raced] = [await saved(), await saved(), await saved()];
    await makeOffer(shop.id, { bannerUploadId: used });
    await makeOffer(shop.id, { bannerUploadId: raced });
    const now = new Date();
    await sweepUploads(scope, now);
    expect((await uploadRow(used)).releasedAt).toBeNull();
    expect(await uploadRow(replaced)).toMatchObject({ status: "ready", releasedAt: now });
    // Released in the same moment an offer was saved with it: the picture must survive.
    await db().update(uploads).set({ releasedAt: now }).where(eq(uploads.id, raced));
    await sweepUploads(scope, new Date(now.getTime() + 25 * hour));
    expect((await uploadRow(used)).status).toBe("ready");
    expect((await uploadRow(raced)).status).toBe("ready");
    expect(await uploadRow(replaced)).toMatchObject({ status: "discarded", reason: "released" });
  }, 60_000);

  it("[P3-13] a banner released as a stale editor saved it is given back by the next sweep; others stay released", async () => {
    const hour = 3600_000;
    const scope = systemScope("test: banner sweep");
    const shop = await makeShop();
    const now = new Date();
    const release = (id: string, purpose?: "logo") =>
      db()
        .update(uploads)
        .set({
          attachedAt: new Date(now.getTime() - 25 * hour),
          releasedAt: new Date(now.getTime() - hour),
          ...(purpose ? { purpose } : {}),
        })
        .where(eq(uploads.id, id));
    const released = async (purpose?: "logo"): Promise<string> => {
      const id = await makeOfferBanner(shop.id);
      await release(id, purpose);
      return id;
    };
    // The sweep released it in the same milliseconds a stale editor saved an offer naming it.
    const raced = await makeOfferBanner(shop.id);
    await makeOffer(shop.id, {
      bannerUploadId: raced,
      status: "draft",
      startsAt: null,
      endsAt: null,
    });
    await release(raced);
    const unnamed = await released();
    const logo = await released("logo");
    const result = await sweepUploads(scope, now);
    expect(result.restored).toBe(1);
    expect((await uploadRow(raced)).releasedAt).toBeNull();
    expect((await uploadRow(unnamed)).releasedAt).not.toBeNull();
    expect((await uploadRow(logo)).releasedAt).not.toBeNull();
    // A second run has nothing to give back.
    expect((await sweepUploads(scope, now)).restored).toBe(0);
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

  it("[P3-04] a render whose job failed for good reads as failed (fix-qa-1212 Owner 3); until then, and for another shop, it doesn't", async () => {
    const t = await team({ staffCanManage: true });
    const other = await team();
    const { uploadId } = await render(t.owner);
    expect((await readUploadState(t.owner, uploadId)).status).toBe("issued");
    // The worker dead-letters the job after its last attempt: the outbox row is marked failed, the upload stays issued.
    await db()
      .update(outbox)
      .set({ failedAt: new Date() })
      .where(
        and(
          eq(outbox.queue, "images"),
          eq(outbox.jobName, "offer-banner"),
          sql`${outbox.payload} -> 'data' ->> 'uploadId' = ${uploadId}`,
        ),
      );
    expect((await uploadRow(uploadId)).status).toBe("issued");
    expect(await readUploadState(t.owner, uploadId)).toEqual({
      uploadId,
      status: "failed",
      reason: null,
      previewUrl: null,
    });
    expect((await readUploadState(t.staff, uploadId)).status).toBe("failed");
    await expect(readUploadState(other.owner, uploadId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // A render still being made is untouched by another render's failure.
    const fresh = await render(t.owner);
    expect((await readUploadState(t.owner, fresh.uploadId)).status).toBe("issued");
    // Security review L5: when the job state can't be read, the banner is still rendering, never an error.
    await db().execute(
      sql`REVOKE EXECUTE ON FUNCTION public.file_jobs_failed(text, text[]) FROM moz_app`,
    );
    try {
      expect((await readUploadState(t.owner, uploadId)).status).toBe("issued");
    } finally {
      await db().execute(
        sql`GRANT EXECUTE ON FUNCTION public.file_jobs_failed(text, text[]) TO moz_app`,
      );
    }
  });
});

describe("[P3-04] render and banner limits (step C security review)", () => {
  /** A finished banner no offer uses yet, `agoMs` old, written past the guards. */
  const looseBanner = async (scope: ShopScope, agoMs = 60_000, attached = false) => {
    const at = new Date(Date.now() - agoMs);
    await db()
      .insert(uploads)
      .values({
        id: newId(),
        shopId: scope.shopId,
        requestedBy: scope.userId,
        purpose: "offer_banner",
        contentType: "image/png",
        size: 1_000,
        status: "ready",
        expiresAt: at,
        etag: '"e"',
        submittedAt: at,
        processedAt: at,
        attachedAt: attached ? at : null,
        createdAt: at,
        variants: [],
      });
  };
  const code = (err: unknown) => (isAppError(err) ? `${err.code}: ${err.message}` : String(err));

  it("[P3-04] 50 banners no offer names in 24 h per shop, then renders and banner uploads are LIMIT_REACHED; used or older ones don't count", async () => {
    const t = await team({ staffCanManage: true });
    for (let i = 0; i < LOOSE_BANNERS_MAX - 2; i++) await looseBanner(t.owner);
    await looseBanner(t.owner, 60_000, true); // saved once, then replaced or its draft deleted: still counts
    await makeOffer(t.shopId); // its banner is in use
    await db()
      .update(uploads)
      .set({ attachedAt: new Date() })
      .where(and(eq(uploads.shopId, t.shopId), sql`${uploads.variants} <> '[]'::jsonb`));
    await looseBanner(t.owner, 25 * 3600_000); // older than the window
    expect((await render(t.owner)).uploadId).toBeTruthy(); // the 50th unused
    const refused = `LIMIT_REACHED: ${TOO_MANY_BANNERS}`;
    expect(code(await render(t.owner).catch((e: unknown) => e))).toBe(refused);
    expect(code(await render(t.staff).catch((e: unknown) => e))).toBe(refused);
    const own = await transaction(t.owner, (tx) =>
      issueUpload(
        t.owner,
        { shopId: t.shopId, purpose: "offer_banner", contentType: "image/png", size: 1_000 },
        tx,
      ),
    ).catch((e: unknown) => e);
    expect(code(own)).toBe(refused);
    // Another shop's banners are its own count.
    const other = await team();
    expect((await render(other.owner)).uploadId).toBeTruthy();
  });

  it("[P3-04] a rendered banner can't be submitted through the browser's route (NOT_FOUND)", async () => {
    const t = await team();
    const { uploadId } = await render(t.owner);
    expect(code(await submitUpload(t.owner, uploadId).catch((e: unknown) => e))).toBe(
      `NOT_FOUND: ${UPLOAD_NOT_FOUND}`,
    );
    expect((await uploadRow(uploadId)).status).toBe("issued");
  });

  it("[P3-04] renderBannerAction: the 31st render in 10 min per user is RATE_LIMITED; with the limiter down it fails closed", async () => {
    const t = await team();
    const owner = await loadPrincipal({
      userId: t.owner.userId,
      mfaVerified: true, // owners sign in with their authenticator
      sessionCreatedAt: new Date(),
    });
    const call = () =>
      runAsPrincipal(owner, () => renderBannerAction({ shopId: t.shopId, spec: SPEC }));
    for (let i = 0; i < 30; i++) {
      const res = await call();
      expect(res, `render ${String(i + 1)}`).toMatchObject({ ok: true });
      // Out of the open-upload hour, so only the action's own limit is in play.
      await db()
        .update(uploads)
        .set({ createdAt: new Date(Date.now() - 2 * 3600_000) })
        .where(eq(uploads.shopId, t.shopId));
    }
    expect(await call()).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    const rows = await db().select().from(uploads).where(eq(uploads.shopId, t.shopId));
    expect(rows).toHaveLength(30);

    const fresh = await team();
    const p = await loadPrincipal({
      userId: fresh.owner.userId,
      mfaVerified: true, // owners sign in with their authenticator
      sessionCreatedAt: new Date(),
    });
    // The action's own limiter is down (it has its own `ratelimit` connection since P2-16 F2).
    vi.spyOn(ratelimitRedis(), "eval").mockRejectedValueOnce(new Error("redis down"));
    expect(
      await runAsPrincipal(p, () => renderBannerAction({ shopId: fresh.shopId, spec: SPEC })),
    ).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await db().select().from(uploads).where(eq(uploads.shopId, fresh.shopId))).toHaveLength(
      0,
    );
  });
});
