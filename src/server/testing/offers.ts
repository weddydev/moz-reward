import "server-only";
/**
 * Test-only (APP_ENV=test) helpers for the offers E2E (P3-04 step E; DECISIONS 4 Dec "P3-04 step E").
 *
 * `runOfferBannerJobs` (`/api/test/offer-banner-jobs`): the worker's `images:offer-banner` for a shop's rendered
 * banners, since E2E runs no worker (P3-04 step E; DECISIONS 4 Dec "P3-04 step E"). It takes the job's steps in
 * order: the spec on the row validated again (`BANNER_SPEC`; a bad one fails the row, as the job does), a 1600 × 900
 * PNG, the same image pipeline (`processImage` for `offer_banner`: 640/1280 AVIF + WebP), the issued row marked
 * submitted with the PNG's size and a `render-<sha256>` ETag, then `writeVariants` and `publishIn`. Two differences
 * from the worker, as in `uploads.ts`: the PNG is drawn in this process by the renderer's own SVG and raster steps
 * (`bannerPng`; the real renderer is a child process started from the worker bundle, which the web's built server
 * code can't start; tests/integration/offer-banners and banner-render.test.ts run the child), and the writes are the test owner's instead of the job's system
 * scope (the web process has no system pool). The outbox row is then marked done.
 */
import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import { dropEndsAt } from "@/lib/offers/rules";
import { addLondonDays } from "@/lib/time";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { featuredSlots, memberships, outbox, privateOffers, uploads } from "@/server/db/schema";
import type { ThreadVariant } from "@/server/images/thread-entry";
import { storage } from "@/server/integrations/storage";
import { type Published, publishIn, writeVariants } from "@/server/jobs/images-pipeline";
import { transaction } from "@/server/repos/_base";
import { lockUploadForJob } from "@/server/repos/uploads";
import { createOffer } from "@/server/services/offers";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import { renderBannerUpload } from "@/server/services/uploads";
import { makeOffer, makeOfferBanner } from "./factories";
import { testImagePipeline } from "./image-pipeline";
import type { ProcessedUpload } from "./uploads";

/**
 * The banner's real 1600 × 900 PNG: `bannerSvg` (template art + glyph outlines) through the renderer's own raster
 * step. Only the process differs from the worker (the child can't be started from the web's built server code), so
 * the owner's list, the editor preview and the customer card show the same art (P3-14 Demo 4: a flat dark stub
 * showed a near-black box). Loaded lazily: the glyph table is 260 KB.
 */
async function bannerPng(spec: BannerSpec): Promise<Buffer> {
  await testImagePipeline(); // the web process's SVG buffer loader stays allowed (KI-224)
  const [{ bannerSvg }, { default: glyphs }, { rasteriseBanner }] = await Promise.all([
    import("@/lib/offers/banner-svg"),
    import("@/lib/offers/banner-glyphs.json"),
    import("@/server/images/banner-raster"),
  ]);
  return rasteriseBanner(bannerSvg(spec, glyphs).svg);
}

/** A template's art alone as its PNG: the shared feed banner below (it stands for many offers, so no words). */
async function bannerArtPng(): Promise<Buffer> {
  await testImagePipeline();
  const [{ bannerArtSvg }, { rasteriseBanner }] = await Promise.all([
    import("@/lib/offers/banner-svg"),
    import("@/server/images/banner-raster"),
  ]);
  return rasteriseBanner(bannerArtSvg("molten"));
}

export async function runOfferBannerJobs(shopId: string): Promise<ProcessedUpload[]> {
  const { processImage } = await testImagePipeline();
  const issued = await db()
    .select({ id: uploads.id, renderSpec: uploads.renderSpec })
    .from(uploads)
    .where(
      and(
        eq(uploads.shopId, shopId),
        eq(uploads.status, "issued"),
        sql`${uploads.purpose}::text = 'offer_banner'`,
        isNotNull(uploads.renderSpec),
      ),
    );
  const out: ProcessedUpload[] = [];
  for (const { id, renderSpec } of issued) {
    await markJobDone(id);
    const spec = BANNER_SPEC.safeParse(renderSpec);
    if (!spec.success) {
      await db()
        .update(uploads)
        .set({ status: "failed", reason: "bad_spec", processedAt: sql`now()` })
        .where(and(eq(uploads.id, id), eq(uploads.status, "issued")));
      out.push({ uploadId: id, status: "rejected", reason: "bad_spec" });
      continue;
    }
    const png = await bannerPng(spec.data);
    const { variants: made } = await processImage(png, "image/png", "offer_banner");
    const processed: ThreadVariant[] = made.map((v) => ({ ...v, body: new Uint8Array(v.body) }));
    const etag = `render-${createHash("sha256").update(png).digest("hex").slice(0, 32)}`;
    const moved = await db()
      .update(uploads)
      .set({ status: "submitted", size: png.length, etag, submittedAt: sql`now()` })
      .where(and(eq(uploads.id, id), eq(uploads.status, "issued")))
      .returning({ id: uploads.id });
    if (moved.length !== 1) continue;
    const row = await db().transaction((tx) => lockUploadForJob(tx, id));
    if (!row) continue;
    const variants = await writeVariants(row, processed);
    const published: Published = await db().transaction((tx) => publishIn(tx, row, variants));
    if ("lost" in published || "full" in published) {
      out.push({ uploadId: id, status: "rejected", reason: "lost" in published ? "lost" : "full" });
      continue;
    }
    out.push({ uploadId: id, status: "ready" });
  }
  return out;
}

async function markJobDone(uploadId: string): Promise<void> {
  await db()
    .update(outbox)
    .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
    .where(
      and(
        eq(outbox.queue, "images"),
        eq(outbox.jobName, "offer-banner"),
        isNull(outbox.dispatchedAt),
        sql`${outbox.payload} -> 'data' ->> 'uploadId' = ${uploadId}`,
      ),
    );
}

const YESTERDAY_SPEC: BannerSpec = BANNER_SPEC.parse({
  template: "crown",
  headline: "Yesterday's treat",
  subtext: "Free cookie with any coffee",
  style: "display",
  align: "center",
  colour: "ink",
});

/**
 * `/api/test/offer-drop-yesterday`: the shop's Daily Drop of yesterday (UK), made through the real service with its
 * clock set to this time yesterday, as the owner, with a template banner (rendered by `runOfferBannerJobs`). E2E
 * can't move the server's clock, so this is how the Re-post journey gets a "yesterday" (the rule itself is unit and
 * integration tested with an injected clock).
 */
export async function makeYesterdayDrop(
  shopId: string,
  ownerId: string,
): Promise<{ offerId: string; title: string }> {
  const owner = mintShopScope({ userId: ownerId, shopId, role: "owner" });
  const { uploadId } = await transaction(owner, (tx) =>
    renderBannerUpload(owner, YESTERDAY_SPEC, tx),
  );
  await runOfferBannerJobs(shopId);
  const title = "Yesterday's free cookie";
  const res = await transaction(owner, (tx) =>
    createOffer(
      owner,
      {
        kind: "daily_drop",
        publish: true,
        ip: "local",
        title,
        description: "A free cookie with any hot drink.",
        terms: null,
        bannerUploadId: uploadId,
        startsAt: "now",
        endsAt: null,
        audience: "all",
        audienceSegment: null,
        ageRestricted: false,
        claimsPerCustomer: 1,
        stockLimit: null,
        notify: false,
      },
      tx,
      addLondonDays(new Date(), -1),
    ),
  );
  return { offerId: res.offerId, title };
}

export type SeedOffer = {
  title: string;
  kind: "shop" | "daily_drop";
  endsInSec?: number | undefined;
  ageRestricted: boolean;
  featured: boolean;
  /** P3-06: a private offer waiting for this member's answer. */
  privateFor?: string | undefined;
};

/** A ready banner with a real file behind it (the feed is shared: any spec may load it). */
export async function storedBanner(shopId: string): Promise<string> {
  const { default: sharp } = await import("sharp");
  const id = await makeOfferBanner(shopId);
  const [row] = await db()
    .select({ variants: uploads.variants })
    .from(uploads)
    .where(eq(uploads.id, id));
  const body = await sharp(await bannerArtPng())
    .resize(1280, 720)
    .webp()
    .toBuffer();
  for (const v of row?.variants ?? []) await storage.put(v.key, body, "image/webp");
  return id;
}

/** `/api/test/offers` (P3-05): live offers for the customer screens, newest last. */
export async function seedOffers(shopId: string, list: readonly SeedOffer[]): Promise<string[]> {
  const now = new Date();
  const ids: string[] = [];
  const bannerUploadId = await storedBanner(shopId);
  for (const [i, o] of list.entries()) {
    const startsAt = new Date(now.getTime() - (list.length - i) * 1_000);
    const id = await makeOffer(shopId, {
      bannerUploadId,
      title: o.title,
      kind: o.kind,
      ageRestricted: o.ageRestricted,
      terms: "One per person. Not with other offers.",
      startsAt,
      ...(o.kind === "daily_drop" ? { endsAt: dropEndsAt(startsAt) } : {}),
      ...(o.endsInSec === undefined
        ? {}
        : { endsAt: new Date(now.getTime() + o.endsInSec * 1_000) }),
      ...(o.privateFor ? { audience: "private" as const } : {}),
    });
    ids.push(id);
    if (o.privateFor) {
      const [m] = await db()
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.userId, o.privateFor), eq(memberships.shopId, shopId)));
      if (!m) throw new Error("seedOffers: privateFor isn't a member");
      await db().insert(privateOffers).values({ offerId: id, membershipId: m.id, shopId });
    }
  }
  if (list.some((o) => o.featured)) {
    const endsAt = new Date(now.getTime() + 3_600_000);
    // 0091's guard allows 3 slots at an instant, and every project's run seeds one into the same database: keep the
    // newest 2 that share this hour (other tests only need some featured card) so this booking always fits. A slot
    // booked through the admin page (it has a request id: featured-slots.spec, P3-13) is kept and counts first.
    await trimFeatured(now, endsAt, 2);
    await db().insert(featuredSlots).values({ id: newId(), shopId, startsAt: now, endsAt });
  }
  await bumpOffersFeed();
  return ids;
}

/**
 * Seeded slots (no request id) sharing `[from, to)` are deleted until `keep` slots are left there; slots booked through
 * the admin page stay, unless they are leftovers of an earlier run (older than 10 minutes).
 */
async function trimFeatured(from: Date, to: Date, keep: number): Promise<void> {
  await db().execute(sql`
    DELETE FROM featured_slots WHERE id IN (
      SELECT id FROM featured_slots
       WHERE cancelled_at IS NULL AND starts_at < ${to.toISOString()}::timestamptz
         AND ends_at > ${from.toISOString()}::timestamptz
       ORDER BY (request_id IS NOT NULL AND created_at > now() - interval '10 minutes') DESC, starts_at DESC, id DESC
      OFFSET ${keep})
    AND (request_id IS NULL OR created_at <= now() - interval '10 minutes')`);
}

/**
 * `/api/test/featured-room` (P3-13): room for one booking through the admin page in the next `hours`. Seeded slots
 * of other specs are trimmed to 1 (they only need some featured card), so the booking fits under the max-3 rule.
 */
export async function makeFeaturedRoom(hours: number): Promise<void> {
  const now = new Date();
  await trimFeatured(
    new Date(now.getTime() - 60_000),
    new Date(now.getTime() + hours * 3_600_000),
    1,
  );
  await bumpOffersFeed();
}
