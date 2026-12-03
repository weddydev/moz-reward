import "server-only";
import { newTagPublicId } from "@/lib/nfc-tag";
import type { TenantScope } from "@/server/authz/scope";
import { runTagBatch, type TagBatchResult } from "./tag-batch-run";
import { renderTagSheetPdf } from "./tag-sheet-pdf";

export type { TagBatchResult } from "./tag-batch-run";

/**
 * `pdf:tag-batch` (P2-14, docs/phases/P2-14-plan.md §3), the worker's job: `runTagBatch` with the real sheet
 * renderer. Loaded on first use by handlers.ts, so pdfkit stays in the worker.
 * admin-scope: the producing admin's job writes and reads the one batch it was asked for, audited (runTagBatch).
 */
export async function renderTagBatchJob(
  payload: { batchId: string },
  scope: TenantScope,
  newId: () => string = newTagPublicId,
): Promise<TagBatchResult> {
  return runTagBatch(payload, scope, renderTagSheetPdf, newId);
}
