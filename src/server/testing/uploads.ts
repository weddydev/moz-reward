import "server-only";
/**
 * Test-only (APP_ENV=test, `/api/test/process-uploads`): the worker's `images:process` for a shop's submitted
 * uploads, since E2E runs no worker and the web process has no system pool (P0-20). It runs the job's own steps:
 * the If-Match read of the submitted object, the same image pipeline (`processImage`: magic bytes, limits,
 * re-encode without metadata), `writeVariants` and `publishIn`. Two differences from the worker: the pipeline runs
 * in this process instead of the isolated image thread (whose entry exists only in the worker bundle), and the
 * publish transaction is the test owner's instead of the job's system scope. Rejections, retries and the sweep
 * are the integration suite's (tests/integration/uploads.test.ts). sharp loads on the first call only.
 */
import { and, asc, eq } from "drizzle-orm";
import { incomingKeyOf, MAX_UPLOAD_BYTES } from "@/lib/uploads";
import { testOwnerDb as db } from "@/server/db/client";
import { uploads } from "@/server/db/schema";
import type { ThreadVariant } from "@/server/images/thread-entry";
import { incomingStorage } from "@/server/integrations/storage";
import { type Published, publishIn, writeVariants } from "@/server/jobs/images-pipeline";
import { lockUploadForJob } from "@/server/repos/uploads";
import { invalidateShopLanding } from "@/server/services/shop-landing";

export type ProcessedUpload = { uploadId: string; status: "ready" | "rejected"; reason?: string };

export async function processSubmittedUploads(shopId: string): Promise<ProcessedUpload[]> {
  const { processImage } = await import("@/server/images/process");
  const { ImageRejected } = await import("@/server/images/rejected");
  const submitted = await db()
    .select({ id: uploads.id })
    .from(uploads)
    .where(and(eq(uploads.shopId, shopId), eq(uploads.status, "submitted")))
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
