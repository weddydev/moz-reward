import "server-only";
/**
 * Test-only (APP_ENV=test) helpers for the offers E2E (P3-04 step E; DECISIONS 4 Dec "P3-04 step E").
 *
 * `runOfferBannerJobs` (`/api/test/offer-banner-jobs`): the worker's `images:offer-banner` for a shop's rendered
 * banners, since E2E runs no worker (P3-04 step E; DECISIONS 4 Dec "P3-04 step E"). It takes the job's steps in
 * order: the spec on the row validated again (`BANNER_SPEC`; a bad one fails the row, as the job does), a 1600 × 900
 * PNG, the same image pipeline (`processImage` for `offer_banner`: 640/1280 AVIF + WebP), the issued row marked
 * submitted with the PNG's size and a `render-<sha256>` ETag, then `writeVariants` and `publishIn`. Two differences
 * from the worker, as in `uploads.ts`: the PNG is a stub of the right size (the real renderer is a child process
 * started from the worker bundle, which the web's built server code can't start; tests/integration/offer-banners
 * and banner-render.test.ts render the real one), and the writes are the test owner's instead of the job's system
 * scope (the web process has no system pool). The outbox row is then marked done.
 */
import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import { addLondonDays } from "@/lib/time";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, uploads } from "@/server/db/schema";
import type { ThreadVariant } from "@/server/images/thread-entry";
import { type Published, publishIn, writeVariants } from "@/server/jobs/images-pipeline";
import { transaction } from "@/server/repos/_base";
import { lockUploadForJob } from "@/server/repos/uploads";
import { createOffer } from "@/server/services/offers";
import { renderBannerUpload } from "@/server/services/uploads";
import type { ProcessedUpload } from "./uploads";

/** A flat 1600 × 900 PNG in the vault's dark ink: the stub raster (the banner canvas, DESIGN §15 screen 17). */
async function stubBannerPng(): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp({ create: { width: 1600, height: 900, channels: 3, background: "#17120a" } })
    .png()
    .toBuffer();
}

export async function runOfferBannerJobs(shopId: string): Promise<ProcessedUpload[]> {
  const { processImage } = await import("@/server/images/process");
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
    if (!BANNER_SPEC.safeParse(renderSpec).success) {
      await db()
        .update(uploads)
        .set({ status: "failed", reason: "bad_spec", processedAt: sql`now()` })
        .where(and(eq(uploads.id, id), eq(uploads.status, "issued")));
      out.push({ uploadId: id, status: "rejected", reason: "bad_spec" });
      continue;
    }
    const png = await stubBannerPng();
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
