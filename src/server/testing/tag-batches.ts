import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox } from "@/server/db/schema";
import { runTagBatch } from "@/server/jobs/tag-batch-run";

/** The stub the E2E sheet is (pdfkit never loads in the web process; tag-sheet-pdf.test.ts renders the real one). */
export const STUB_TAG_SHEET_PDF = Buffer.from(
  "%PDF-1.7\n% Moz Rewards E2E stub tag sheet\n%%EOF\n",
  "latin1",
);

/**
 * Test-only (APP_ENV=test): the worker's `pdf:tag-batch` for one batch in E2E, which runs no worker (P2-14). Runs the
 * job's own code (`runTagBatch`: every tag written in one transaction, audited, then the batch marked ready) under
 * the scope that wrote the outbox row, as the worker does, with a stub sheet stored at the real key; then marks the
 * row done. Returns how many tags it wrote (0 when the batch has no pending job).
 */
export async function runTagBatchJobs(batchId: string): Promise<number> {
  const rows = await db()
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "pdf"),
        eq(outbox.jobName, "tag-batch"),
        isNull(outbox.dispatchedAt),
        sql`${outbox.payload} -> 'data' ->> 'batchId' = ${batchId}`,
      ),
    );
  let written = 0;
  for (const row of rows) {
    const scope = tenantScopeFromOutbox(row);
    if (!scope) throw new Error(`runTagBatchJobs: no scope on outbox row ${row.id}`);
    const result = await runTagBatch({ batchId }, scope, () => Promise.resolve(STUB_TAG_SHEET_PDF));
    if ("written" in result) written += result.written;
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, row.id));
  }
  return written;
}
