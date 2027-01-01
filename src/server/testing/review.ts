import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";
import { testOwnerDb as db } from "@/server/db/client";
import { featureFlags, uploads } from "@/server/db/schema";
import { sealSampleNumbers } from "@/server/services/review-numbers";
import { storedBanner } from "./offers";

/**
 * Re-creates the review account's fixed rows as migration 0168 does (W7 part 1), through the same SQL function:
 * test databases are emptied between files (`truncateAll`), which removes the migration's rows.
 */
export async function ensureReviewAccount(): Promise<void> {
  await db().execute(sql`SELECT public.review_account_ensure()`);
}

/**
 * `/api/test/review-content` (W7 part 5): what the worker's health tick does a minute after the switch goes on, since
 * the E2E server runs no worker. The same SQL definer as `refreshReviewContent`, which writes nothing while the switch
 * is off; only the banner differs (the web process can't start the worker's renderer, see `offers.ts`). The service
 * itself, banner included: tests/integration/review-content.test.ts.
 */
export async function refreshReviewContentNow(): Promise<void> {
  const ready = await db()
    .select({ id: uploads.id })
    .from(uploads)
    .where(
      and(
        eq(uploads.shopId, REVIEW_SHOP_ID),
        eq(uploads.purpose, "offer_banner"),
        eq(uploads.status, "ready"),
        isNull(uploads.releasedAt),
      ),
    );
  if (ready.length === 0) await storedBanner(REVIEW_SHOP_ID);
  await db().execute(sql`SELECT public.review_content_refresh()`);
  await sealSampleNumbers(db());
}

/** `/api/test/review-close`: the switch off whatever a failed spec left, then the health tick's clean-up. */
export async function closeReviewAccess(): Promise<void> {
  await db()
    .update(featureFlags)
    .set({ enabled: false })
    .where(eq(featureFlags.key, "review_access"));
  await db().execute(sql`SELECT public.review_content_clean()`);
}
