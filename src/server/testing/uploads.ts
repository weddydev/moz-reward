import "server-only";
/**
 * Test-only (APP_ENV=test, `/api/test/process-uploads`): the worker's `images:process` for a shop's submitted
 * uploads (or, P4-01 step G2, a customer's listing photos), since E2E runs no worker and the web process has no system pool (P0-20). It runs the job's own steps:
 * the If-Match read of the submitted object, the same image pipeline (`processImage`: magic bytes, limits,
 * re-encode without metadata), `writeVariants` and `publishIn`. Two differences from the worker: the pipeline runs
 * in this process instead of the isolated image thread (whose entry exists only in the worker bundle), and the
 * publish transaction is the test owner's instead of the job's system scope. A rejection is finished like the job's
 * (original deleted, row `rejected` with its reason: P3-04's rejected-upload E2E); retries and the sweep are the
 * integration suite's (tests/integration/uploads.test.ts). sharp loads on the first call only.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { incomingKeyOf, MAX_UPLOAD_BYTES } from "@/lib/uploads";
import { testOwnerDb as db } from "@/server/db/client";
import { uploads } from "@/server/db/schema";
import type { ThreadVariant } from "@/server/images/thread-entry";
import { incomingStorage } from "@/server/integrations/storage";
import { type Published, publishIn, writeVariants } from "@/server/jobs/images-pipeline";
import { lockUploadForJob } from "@/server/repos/uploads";
import { invalidateShopLanding } from "@/server/services/shop-landing";
import { testImagePipeline } from "./image-pipeline";

export type ProcessedUpload = { uploadId: string; status: "ready" | "rejected"; reason?: string };

/** A shop's uploads, or (P4-01 step G2) a customer's own listing photos (no shop). */
export type UploadsOf = { shopId: string } | { ownerUserId: string };

export async function processSubmittedUploads(of: UploadsOf): Promise<ProcessedUpload[]> {
  const { processImage } = await testImagePipeline();
  const { ImageRejected } = await import("@/server/images/rejected");
  const whose =
    "shopId" in of
      ? eq(uploads.shopId, of.shopId)
      : and(isNull(uploads.shopId), eq(uploads.ownerUserId, of.ownerUserId));
  const submitted = await db()
    .select({ id: uploads.id })
    .from(uploads)
    .where(and(whose, eq(uploads.status, "submitted")))
    .orderBy(asc(uploads.submittedAt));
  const out: ProcessedUpload[] = [];
  for (const { id } of submitted) {
    const row = await db().transaction((tx) => lockUploadForJob(tx, id));
    if (!row) continue;
    const bytes = await incomingStorage.getCapped(
      incomingKeyOf(row),
      MAX_UPLOAD_BYTES,
      row.etag ?? undefined,
    );
    let processed: ThreadVariant[];
    try {
      const { variants } = await processImage(bytes, row.contentType, row.purpose);
      processed = variants.map((v) => ({ ...v, body: new Uint8Array(v.body) }));
    } catch (err) {
      if (err instanceof ImageRejected) {
        // As the job's `reject`: the original goes, then the row is finished with the reason the page shows.
        await incomingStorage.delete(incomingKeyOf(row));
        await db()
          .update(uploads)
          .set({ status: "rejected", reason: err.reason, processedAt: sql`now()` })
          .where(and(eq(uploads.id, id), eq(uploads.status, "submitted")));
        out.push({ uploadId: id, status: "rejected", reason: err.reason });
        continue;
      }
      throw err;
    }
    const variants = await writeVariants(row, processed);
    const published: Published = await db().transaction((tx) => publishIn(tx, row, variants));
    if ("lost" in published || "full" in published) {
      out.push({ uploadId: id, status: "rejected", reason: "lost" in published ? "lost" : "full" });
      continue;
    }
    if (published.shopCode) await invalidateShopLanding(published.shopCode);
    await incomingStorage.delete(incomingKeyOf(row));
    out.push({ uploadId: id, status: "ready" });
  }
  return out;
}
