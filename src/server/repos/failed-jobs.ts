import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import type { AuditAction } from "@/lib/audit-catalog";
import { type AdminScope, auditActor, type SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { type FailedJobStatus, failedJobs } from "@/server/db/schema";
import { redactText } from "@/server/jobs/redact";
import { recordAudit } from "@/server/services/audit";
import { transaction, withScope } from "./_base";

/**
 * Dead letters on the admin System page (P2-15 step D, plan §4; migration 0088). `failed_jobs` has no web grant: the
 * admin owner reads and changes it only through the moz_ops_admin definers `failed_jobs_page` and
 * `failed_job_request`. The worker's side (system scope, moz_worker) acts on a `retrying` row only when its
 * `retry_count` matches the request (design check MEDIUM 6), and records each outcome as a system audit row (LOW 6).
 */

export type FailedJobRow = {
  id: string;
  queue: string;
  jobName: string;
  jobId: string;
  attempts: number;
  retryCount: number;
  failedAt: Date;
  status: FailedJobStatus;
  /** At most 300 characters, redacted again on read. */
  error: string;
  /** An erasure replaced the payload: the job can't be re-run, only discarded. */
  erased: boolean;
  resolutionNote: string | null;
};

export const FAILED_JOBS_PAGE_SIZE = 50;

/** One page of dead letters, newest first, before the (failedAt, id) cursor. Owner only (definer). */
// admin-scope: the platform's own dead-letter list (no shop data), owner only in the definer; callers wrap it in adminRead
export async function readFailedJobsPage(
  scope: AdminScope,
  tx: Transaction,
  before: { at: Date; id: string } | null,
  limit = FAILED_JOBS_PAGE_SIZE,
): Promise<FailedJobRow[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        id: string;
        queue: string;
        job_name: string;
        job_id: string;
        attempts: number;
        retry_count: number;
        failed_at: Date | string;
        status: FailedJobStatus;
        error: string;
        erased: boolean;
        resolution_note: string | null;
      }>(
        sql`SELECT * FROM public.failed_jobs_page(${before?.at.toISOString() ?? null}::timestamptz, ${before?.id ?? null}::uuid, ${limit})`,
      ),
    tx,
  );
  return [...rows].map((r) => ({
    id: r.id,
    queue: r.queue,
    jobName: r.job_name,
    jobId: r.job_id,
    attempts: r.attempts,
    retryCount: r.retry_count,
    failedAt: new Date(r.failed_at),
    status: r.status,
    error: redactText(r.error),
    erased: r.erased,
    resolutionNote: r.resolution_note,
  }));
}

export type FailedJobAction = "retry" | "discard";
export type FailedJobRequest =
  | { outcome: "ok"; status: FailedJobStatus; retryCount: number; queue: string; jobName: string }
  | { outcome: "not_found" }
  | { outcome: "erased" | "not_failed"; status: FailedJobStatus };

/** Moves one dead letter from `failed` to `retrying` or `discarded` (definer; the caller audits and queues). */
// admin-scope: an audited retry / discard of one platform dead letter, owner only in the definer
export async function requestFailedJob(
  scope: AdminScope,
  tx: Transaction,
  id: string,
  action: FailedJobAction,
): Promise<FailedJobRequest> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{
        outcome: "ok" | "not_found" | "erased" | "not_failed";
        status: FailedJobStatus | null;
        retry_count: number | null;
        queue: string | null;
        job_name: string | null;
      }>(sql`SELECT * FROM public.failed_job_request(${id}::uuid, ${action})`),
    tx,
  );
  if (!row || row.outcome === "not_found") return { outcome: "not_found" };
  if (row.outcome === "ok") {
    return {
      outcome: "ok",
      status: row.status ?? "failed",
      retryCount: row.retry_count ?? 0,
      queue: row.queue ?? "",
      jobName: row.job_name ?? "",
    };
  }
  return { outcome: row.outcome, status: row.status ?? "failed" };
}

/** fix-qa-1212 M7: the file-job dead letters like one example (definer: owner only, file jobs only, ≤ 500). */
export type DiscardLikePreview = {
  queue: string;
  jobName: string;
  matching: number;
  shownAt: Date;
  /** First 16 hex of the error's SHA-256: the audit row names the error without its text. */
  errorHash: string;
} | null;

// admin-scope: the platform's own dead letters (no shop data), owner only (definer); a count and a hash, no rows
export async function previewDiscardLike(
  scope: AdminScope,
  tx: Transaction,
  exampleId: string,
): Promise<DiscardLikePreview> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{
        queue: string;
        job_name: string;
        matching: number;
        shown_at: string | Date;
        error_hash: string;
      }>(sql`SELECT * FROM public.failed_jobs_like(${exampleId}::uuid)`),
    tx,
  );
  if (!row) return null;
  return {
    queue: row.queue,
    jobName: row.job_name,
    matching: row.matching,
    shownAt: new Date(row.shown_at),
    errorHash: row.error_hash,
  };
}

/** Discards at most `max` of them that failed at or before `shownAt`; each discarded row's id and retry count. */
// admin-scope: an audited bulk discard of platform dead letters, owner only (definer), file jobs only
export async function discardLike(
  scope: AdminScope,
  tx: Transaction,
  exampleId: string,
  shownAt: Date,
  max: number,
): Promise<{ id: string; retryCount: number }[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string; retry_count: number }>(
        sql`SELECT * FROM public.failed_jobs_discard_like(${exampleId}::uuid, ${shownAt.toISOString()}::timestamptz, ${max}::integer)`,
      ),
    tx,
  );
  return [...rows].map((r) => ({ id: r.id, retryCount: r.retry_count }));
}

// ── Worker side (system scope) ──────────────────────────────────────────────────────────────────────────────

export type FailedJobState = {
  id: string;
  queue: string;
  jobId: string;
  status: FailedJobStatus;
  retryCount: number;
  /** The customer's erasure redacted the row (its BullMQ copy may still hold the original data). */
  erased: boolean;
};

export async function readFailedJobState(
  scope: SystemScope,
  id: string,
): Promise<FailedJobState | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        id: failedJobs.id,
        queue: failedJobs.queue,
        jobId: failedJobs.jobId,
        status: failedJobs.status,
        retryCount: failedJobs.retryCount,
        // The same test as `failed_jobs_page` and `failed_job_request` (0088).
        erased: sql<boolean>`${failedJobs.payload} = '{"redacted":"erasure"}'::jsonb`,
      })
      .from(failedJobs)
      .where(eq(failedJobs.id, id))
      .limit(1),
  );
  return row ?? null;
}

/** A worker outcome's audit row, as the system (design check LOW 6). Ids, queue and job name only. */
const systemAudit = (
  tx: Transaction,
  scope: SystemScope,
  row: { id: string; queue: string; jobName: string; retryCount: number },
  entry: { action: AuditAction },
): Promise<void> =>
  recordAudit(tx, {
    ...auditActor(scope),
    action: entry.action,
    entity: "failed_job",
    entityId: row.id,
    meta: { queue: row.queue, job: row.jobName, retryCount: row.retryCount },
  });

/**
 * A retry whose BullMQ job is gone (kept 7 days), can't be re-run or was erased: back to `failed` with a note,
 * only while the row is still the `retrying` row of that request. Audited `job.retry_unavailable`. True when it
 * changed the row.
 */
export async function markRetryUnavailable(
  scope: SystemScope,
  id: string,
  retryCount: number,
  note: string,
): Promise<boolean> {
  return transaction(scope, async (tx) => {
    const [row] = await tx
      .update(failedJobs)
      .set({ status: "failed", retryingSince: null, resolutionNote: note })
      .where(
        and(
          eq(failedJobs.id, id),
          eq(failedJobs.status, "retrying"),
          eq(failedJobs.retryCount, retryCount),
        ),
      )
      .returning({ id: failedJobs.id, queue: failedJobs.queue, jobName: failedJobs.jobName });
    if (!row) return false;
    await systemAudit(tx, scope, { ...row, retryCount }, { action: "job.retry_unavailable" });
    return true;
  });
}

/** A retried job completed: its `retrying` row becomes `succeeded` (audited). No row changes for any other job. */
export async function markRetrySucceeded(
  scope: SystemScope,
  queue: string,
  jobId: string,
): Promise<boolean> {
  return transaction(scope, async (tx) => {
    const [row] = await tx
      .update(failedJobs)
      .set({ status: "succeeded", resolvedAt: sql`now()`, retryingSince: null })
      .where(
        and(
          eq(failedJobs.queue, queue),
          eq(failedJobs.jobId, jobId),
          eq(failedJobs.status, "retrying"),
        ),
      )
      .returning({
        id: failedJobs.id,
        queue: failedJobs.queue,
        jobName: failedJobs.jobName,
        retryCount: failedJobs.retryCount,
      });
    if (!row) return false;
    await systemAudit(tx, scope, row, { action: "job.retry_succeeded" });
    return true;
  });
}

/** How long a retry may stay `retrying` before the hourly step returns it to `failed` (plan §4, M6). */
export const RETRY_STUCK_MS = 6 * 60 * 60_000;
export const RETRY_STUCK_NOTE = "Retry didn't report back";

/** Rows `retrying` for more than 6 h go back to `failed` with a note, each audited `job.retry_stuck`. */
export async function returnStuckRetries(
  scope: SystemScope,
  now = new Date(),
): Promise<{ stuck: number }> {
  return transaction(scope, async (tx) => {
    const rows = await tx
      .update(failedJobs)
      .set({ status: "failed", retryingSince: null, resolutionNote: RETRY_STUCK_NOTE })
      .where(
        and(
          eq(failedJobs.status, "retrying"),
          lt(failedJobs.retryingSince, new Date(now.getTime() - RETRY_STUCK_MS)),
        ),
      )
      .returning({
        id: failedJobs.id,
        queue: failedJobs.queue,
        jobName: failedJobs.jobName,
        retryCount: failedJobs.retryCount,
      });
    for (const row of rows) await systemAudit(tx, scope, row, { action: "job.retry_stuck" });
    return { stuck: rows.length };
  });
}
