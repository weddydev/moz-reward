import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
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

export async function refreshReviewContent(scope: SystemScope): Promise<void> {
  // Without a banner the offers wait for the next run; the rest is refreshed all the same.
  await ensureBanner(scope).catch((err: unknown) => {
    log().error({ err }, "review shop's offer banner not made");
  });
  await withScope(scope, (q) => q.execute(sql`SELECT public.review_content_refresh()`));
}

/** How many rows went. */
export async function cleanReviewContent(scope: SystemScope): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(sql`SELECT public.review_content_clean() AS n`),
  );
  return [...rows][0]?.n ?? 0;
}

/** One ready banner for the review shop's offers, made as the image job makes them; files go up only with a new row. */
async function ensureBanner(scope: SystemScope): Promise<void> {
  const [ready] = await withScope(scope, (q) =>
    q
      .select({ id: uploads.id })
      .from(uploads)
      .where(
        and(
          eq(uploads.shopId, REVIEW_SHOP_ID),
          eq(uploads.purpose, "offer_banner"),
          eq(uploads.status, "ready"),
          isNull(uploads.releasedAt),
        ),
      )
      .limit(1),
  );
  if (ready) return;
  const source = await renderBanner(BANNER);
  const processed = await processImageInThread(source, "image/png", "offer_banner");
  const row = { id: newId(), shopId: REVIEW_SHOP_ID, purpose: "offer_banner" as const };
  const prefix = variantPrefixOf(row);
  const variants: UploadVariant[] = [];
  for (const v of processed) {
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
