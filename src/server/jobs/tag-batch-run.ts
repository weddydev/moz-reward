import "server-only";
import { newTagPublicId, tagUrl } from "@/lib/nfc-tag";
import type { AdminScope, TenantScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { privateStorage, tagSheetKey } from "@/server/integrations/storage";
import { log } from "@/server/log";
import { captureJobSkipped } from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import {
  batchSheetRows,
  countBatchTags,
  insertBatchTags,
  lockBatch,
  markBatchReady,
} from "@/server/repos/tag-batches";
import { audit } from "@/server/services/audit";
import type { TagSheetInput } from "./tag-sheet-pdf";

/** Renders a batch's sheet: `renderTagSheetPdf` in the worker (tag-batch-job.ts), a stub in E2E (no pdfkit there). */
export type TagSheetRenderer = (input: TagSheetInput) => Promise<Buffer>;

export type TagBatchResult =
  | { batchId: string; written: number; tags: number; bytes: number }
  | { batchId: string; skipped: "not-visible" | "ready" };

/**
 * The batch stays "Generating…" when its creator lost owner/support before the job ran: a retry can't fix that, so
 * it is a warning in the logs and Sentry for a person to act on (P2-C close code review L1).
 */
function notVisible(batchId: string, why: string): void {
  log().warn({ batchId }, `tag batch skipped: ${why}`);
  captureJobSkipped("Tag batch skipped: its creator can't produce it", {
    queue: "pdf",
    job: "tag-batch",
    ids: { batchId },
  });
}

/**
 * `pdf:tag-batch` (P2-14, docs/phases/P2-14-plan.md §3): makes a batch's tags and its printable sheet. Runs under
 * the admin owner/support who created the batch; a scope that no longer sees it (removed, or lost the role) ends
 * the job without a retry.
 *
 * 1. One transaction locks the batch and writes **all** its tags (`tags_per_shop` for each shop, fresh 80-bit IDs),
 *    audited, unless they already exist (a retry). Any failure rolls the whole set back: never a half-written
 *    batch. A second run of the same job waits on the lock, then finds the tags.
 * 2. Renders the sheet from the stored rows to `tag-sheets/<batchId>.pdf` (same key on a retry, so a crash after
 *    the upload only renders it again), then marks the batch ready (guard: generating → ready, with that key).
 * The renderer is passed in so this module never reaches pdfkit: the worker's job (tag-batch-job.ts) passes the real
 * one, and E2E's test API (which runs no worker) a stub at the same key. `newId` is injectable so a test can make
 * the insert fail half-way.
 * admin-scope: the producing admin's job writes and reads the one batch it was asked for, audited.
 */
export async function runTagBatch(
  { batchId }: { batchId: string },
  scope: TenantScope,
  render: TagSheetRenderer,
  newId: () => string = newTagPublicId,
): Promise<TagBatchResult> {
  if (scope.kind !== "admin" || (scope.role !== "owner" && scope.role !== "support")) {
    notVisible(batchId, "not an admin owner/support");
    return { batchId, skipped: "not-visible" };
  }
  const admin: AdminScope = scope;
  const step1 = await transaction(admin, async (tx) => {
    const batch = await lockBatch(admin, tx, batchId);
    if (!batch) return null;
    if (batch.status === "ready") return { batch, written: -1 };
    if ((await countBatchTags(admin, tx, batchId)) > 0) return { batch, written: 0 };
    const tags = batch.shopIds.flatMap((shopId) =>
      Array.from({ length: batch.tagsPerShop }, () => ({ shopId, publicId: newId() })),
    );
    await insertBatchTags(admin, tx, batchId, tags);
    await audit(tx, {
      actor: admin,
      action: "nfc_tag_batch.tags_written",
      entity: "nfc_tag_batch",
      entityId: batchId,
      meta: { shops: batch.shopIds.length, tagsPerShop: batch.tagsPerShop, tags: tags.length },
    });
    return { batch, written: tags.length };
  });
  if (!step1) {
    notVisible(batchId, "not visible to its producer");
    return { batchId, skipped: "not-visible" };
  }
  if (step1.written < 0) return { batchId, skipped: "ready" };
  const { batch } = step1;

  const rows = await transaction(admin, (tx) => batchSheetRows(admin, tx, batch));
  const appUrl = env().APP_URL;
  const pdf = await render({
    batchId,
    createdAt: batch.createdAt,
    tags: rows.map((r) => ({
      publicId: r.publicId,
      url: tagUrl(r.publicId, appUrl),
      shopName: r.shopName,
      shopCode: r.shopCode,
    })),
  });
  const key = tagSheetKey(batchId);
  await privateStorage.put(key, pdf, "application/pdf");
  await transaction(admin, (tx) => markBatchReady(admin, tx, batchId, key));
  log().info(
    { batchId, written: step1.written, tags: rows.length, bytes: pdf.length },
    "tag batch ready",
  );
  return { batchId, written: step1.written, tags: rows.length, bytes: pdf.length };
}
