import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { BannerSpec } from "@/lib/offers/banner-spec-base";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";
import type { SystemScope } from "@/server/authz/scope";
import { uploads } from "@/server/db/schema";
import { processImageInThread } from "@/server/images/thread";
import { storage } from "@/server/integrations/storage";
import { renderBanner } from "@/server/jobs/images-job";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import { sealSampleNumbers } from "@/server/services/review-numbers";

/**
 * W7 part 3b (C-327, `docs/plans/review-account.md` A5, Q2): the review shop's and account's dated content while the
 * switch is on, and the clean-up of what a reviewer left while it is off. The health tick calls one of the two every
 * minute, so a switch-off by hand, by the failure counter or by expiry all end here, and no job can be lost. Both are
 * definers in 0168 that name the fixed ids themselves and write nothing when there is nothing to do.
 */
const BANNER: BannerSpec = {
  template: "molten",
  headline: "Sample offer",
  subtext: "For Google Play's app review",
  style: "headline",
  align: "left",
  colour: "pearl",
};

/** After a banner that failed: the health tick comes every minute, the next try only after this. */
export const BANNER_RETRY_MS = 10 * 60_000;
/** All of one try, rendering to last upload: it runs inside the health tick, whose liveness key lasts 3 minutes. */
const BANNER_BUDGET_MS = 30_000;
let bannerNotBefore = 0;

export async function refreshReviewContent(
  scope: SystemScope,
  now: number = Date.now(),
): Promise<void> {
  // Without a banner the offers wait for the next run; the rest is refreshed all the same.
  if (now >= bannerNotBefore) {
    await ensureBanner(scope).catch((err: unknown) => {
      bannerNotBefore = now + BANNER_RETRY_MS;
      log().error({ err }, "review shop's offer banner not made");
    });
  }
  await withScope(scope, (q) => q.execute(sql`SELECT public.review_content_refresh()`));
  // After it: it makes a deleted sample listing again, without a number.
  await withScope(scope, sealSampleNumbers);
}

/** How many rows went. */
export async function cleanReviewContent(scope: SystemScope): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(sql`SELECT public.review_content_clean() AS n`),
  );
  return [...rows][0]?.n ?? 0;
}

/**
 * The next banner's id, the same on every try until its row is in: a failed try's files are overwritten, and the upload
 * sweep finds them under that row's prefix. Made from the newest banner row, so one that was released is followed by an
 * id of its own.
 */
function nextBannerId(newest: string | undefined): string {
  const hex = createHash("sha256")
    .update(`review-banner:${newest ?? "first"}`)
    .digest("hex");
  // A version 8 (made by the application) UUID.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** One ready banner for the review shop's offers, made as the image job makes them; files go up only for a new row. */
async function ensureBanner(scope: SystemScope): Promise<void> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: uploads.id, status: uploads.status, releasedAt: uploads.releasedAt })
      .from(uploads)
      .where(and(eq(uploads.shopId, REVIEW_SHOP_ID), eq(uploads.purpose, "offer_banner")))
      .orderBy(desc(uploads.createdAt)),
  );
  if (rows.some((r) => r.status === "ready" && r.releasedAt === null)) return;
  const deadline = Date.now() + BANNER_BUDGET_MS;
  const left = (): number => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("no time left in this run for the review shop's banner");
    return ms;
  };
  const source = await renderBanner(BANNER, left());
  const processed = await processImageInThread(source, "image/png", "offer_banner", left());
  const row = {
    id: nextBannerId(rows[0]?.id),
    shopId: REVIEW_SHOP_ID,
    purpose: "offer_banner" as const,
  };
  const prefix = variantPrefixOf(row);
  const variants: UploadVariant[] = [];
  for (const v of processed) {
    left();
    const key = `${prefix}${v.hash}-${String(v.width)}.${v.format}`;
    await storage.put(key, Buffer.from(v.body), `image/${v.format}`);
    variants.push({ format: v.format, width: v.width, height: v.height, key });
  }
  const at = new Date();
  await withScope(scope, (q) =>
    q.insert(uploads).values({
      ...row,
      contentType: "image/png",
      size: source.length,
      status: "ready",
      expiresAt: at,
      etag: `"review-${createHash("sha256").update(source).digest("hex").slice(0, 16)}"`,
      submittedAt: at,
      processedAt: at,
      attachedAt: at,
      variants,
    }),
  );
}
