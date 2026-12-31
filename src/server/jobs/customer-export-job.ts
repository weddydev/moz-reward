import "server-only";
import type { AuditAction } from "@/lib/audit-catalog";
import { customerExportHead, customerExportLine } from "@/lib/customer-export";
import { currencyOf } from "@/lib/money";
import { systemScope, type SystemScope, type TenantScope } from "@/server/authz/scope";
import { privateStorage } from "@/server/integrations/storage";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import {
  customerExportKey,
  type ExportCursor,
  exportBatch,
  exportShopCountry,
  exportsToSweep,
  failExport,
  failStaleExports,
  finishExport,
  isActiveOwner,
  markExportSwept,
  readExportForJob,
} from "@/server/repos/customer-exports";
import { audit } from "@/server/services/audit";
import { isFinalAttempt } from "./attempts";
import type { Job } from "bullmq";

/**
 * `exports:customer-list` (P2-03): one owner's customer CSV. The payload is the export id only; the shop and the
 * requester come from the row. Runs as the requesting owner's tenant scope (the outbox row's), which must match
 * the row, and the requester must still be an active owner when the job runs (else the export fails, audited).
 * Members are read by the worker role in keyset batches (no OFFSET, no single huge query), so a shop with
 * 100k members finishes well inside the worker's 60 s statement limit per batch.
 */

const JOB_SCOPE = systemScope("worker: customer list export (one shop, from the export row)");
export const EXPORT_BATCH = 1_000;

export type CustomerExportResult =
  | { exportId: string; rows: number; bytes: number }
  | { exportId: string; skipped: "not-found" | "not-pending" | "scope-mismatch" | "lost-race" }
  | { exportId: string; failed: "requester_not_owner" };

async function auditSystem(
  scope: SystemScope,
  entry: { action: AuditAction; entityId: string; meta?: Record<string, unknown> },
): Promise<void> {
  await withScope(scope, (q) => audit(q, { actor: scope, entity: "customer_export", ...entry }));
}

export async function runCustomerExportJob(
  { exportId }: { exportId: string },
  scope: TenantScope,
  opts: { batch?: number } = {},
): Promise<CustomerExportResult> {
  const sys = JOB_SCOPE;
  const batchSize = opts.batch ?? EXPORT_BATCH;
  const row = await readExportForJob(sys, exportId);
  if (!row) return { exportId, skipped: "not-found" };
  if (row.status !== "pending") return { exportId, skipped: "not-pending" };
  if (scope.kind !== "shop" || scope.shopId !== row.shopId || scope.userId !== row.requestedBy) {
    // Never reachable through the app (the request wrote both); refuse rather than export under the wrong name.
    log().error(
      { exportId, scope: scope.kind },
      "customer export: job scope does not match the export row",
    );
    await failExport(sys, row, "scope_mismatch");
    return { exportId, skipped: "scope-mismatch" };
  }
  if (!(await isActiveOwner(sys, row.shopId, row.requestedBy))) {
    if (await failExport(sys, row, "requester_not_owner")) {
      await auditSystem(sys, {
        action: "customer.export_failed",
        entityId: row.id,
        meta: { reason: "requester_not_owner", shopId: row.shopId },
      });
    }
    return { exportId, failed: "requester_not_owner" };
  }

  const country = await exportShopCountry(sys, row.shopId);
  const parts: string[] = [customerExportHead(currencyOf(country))];
  let after: ExportCursor | null = null;
  let rows = 0;
  for (;;) {
    const batch = await exportBatch(sys, row.shopId, after, batchSize);
    for (const r of batch) parts.push(customerExportLine(r, country));
    rows += batch.length;
    const last = batch.at(-1);
    if (batch.length < batchSize || !last) break;
    after = last.cursor;
  }
  const body = Buffer.from(parts.join(""), "utf8");
  const key = customerExportKey(row);
  await privateStorage.put(key, body, "text/csv; charset=utf-8");
  if (!(await finishExport(sys, row, { rowCount: rows, fileKey: key }))) {
    // A sweep timed it out, or a retry finished first: the file goes, the row keeps its state.
    await privateStorage.delete(key);
    return { exportId, skipped: "lost-race" };
  }
  await auditSystem(sys, {
    action: "customer.export_ready",
    entityId: row.id,
    meta: { rows, shopId: row.shopId },
  });
  return { exportId, rows, bytes: body.length };
}

/**
 * The worker's entry (fix-qa-1212, security design check M5): a failure on the job's last attempt marks the export
 * `failed` (`job_failed`, audited once), so the owner's dialog says so at once and a new export can be asked for
 * (one pending export per shop) instead of waiting for the 30-minute sweep. An earlier attempt leaves it pending
 * for the retry. The job's own error is rethrown either way (dead-lettered as before).
 */
export async function runCustomerExportAttempt(
  payload: { exportId: string },
  scope: TenantScope,
  job: Pick<Job, "attemptsMade" | "opts">,
): Promise<CustomerExportResult> {
  try {
    return await runCustomerExportJob(payload, scope);
  } catch (err) {
    if (isFinalAttempt(job, err)) {
      try {
        const row = await readExportForJob(JOB_SCOPE, payload.exportId);
        if (row && (await failExport(JOB_SCOPE, row, "job_failed"))) {
          await auditSystem(JOB_SCOPE, {
            action: "customer.export_failed",
            entityId: row.id,
            meta: { reason: "job_failed", shopId: row.shopId },
          });
        }
      } catch (markErr) {
        // Keep the job's own error; the hourly sweep still fails the export after 30 minutes.
        log().warn(
          { exportId: payload.exportId, err: markErr },
          "customer export: failed mark not written",
        );
      }
    }
    throw err;
  }
}

/** Files are kept this long after the export finished. */
export const EXPORT_FILE_TTL_MS = 24 * 60 * 60 * 1000;
/** A pending export older than this is failed: the job died (its retries are spent within minutes). */
export const EXPORT_STALE_MS = 30 * 60 * 1000;
const SWEEP_BATCH = 200;

/**
 * `scheduled:customer-exports-sweep` (hourly): removes export files over 24 hours old from the private bucket
 * and fails pending exports whose job never finished, so the shop can ask again.
 */
export async function sweepCustomerExports(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ swept: number; timedOut: number }> {
  let swept = 0;
  const before = new Date(now.getTime() - EXPORT_FILE_TTL_MS);
  for (;;) {
    const due = await exportsToSweep(scope, before, SWEEP_BATCH);
    for (const r of due) {
      // Only the key this row's file can have is deleted; a row with any other key is just cleared.
      if (r.fileKey === customerExportKey(r)) await privateStorage.delete(r.fileKey);
      if (await markExportSwept(scope, r.id)) swept += 1;
    }
    if (due.length < SWEEP_BATCH) break;
  }
  const timedOut = await failStaleExports(scope, new Date(now.getTime() - EXPORT_STALE_MS));
  return { swept, timedOut };
}
