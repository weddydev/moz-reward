import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { auditActor, type SystemScope } from "@/server/authz/scope";
import { failedJobs, jobCursors, jobHeartbeats } from "@/server/db/schema";
import { recordAudit } from "@/server/services/audit";
import { poolFor, transaction } from "./_base";

/**
 * Dead-letter entry for a job that exhausted its retries. Re-failing the same job updates its row: back to `failed`,
 * `retry_count` kept (P2-15 step D, the worker's replay guard). A row that was `retrying` (an admin owner's retry
 * failed again) is audited `job.retry_failed_again` in the same transaction (design check LOW 6).
 */
export async function recordFailedJob(
  scope: SystemScope,
  row: {
    queue: string;
    jobName: string;
    jobId: string;
    payload: unknown;
    error: string;
    attempts: number;
  },
): Promise<void> {
  await transaction(scope, async (tx) => {
    const [prev] = await tx
      .select({ status: failedJobs.status })
      .from(failedJobs)
      .where(and(eq(failedJobs.queue, row.queue), eq(failedJobs.jobId, row.jobId)))
      .for("update");
    const [saved] = await tx
      .insert(failedJobs)
      .values(row)
      .onConflictDoUpdate({
        target: [failedJobs.queue, failedJobs.jobId],
        set: {
          payload: row.payload,
          error: row.error,
          attempts: row.attempts,
          failedAt: sql`now()`,
          resolvedAt: null,
          status: "failed",
          retryingSince: null,
          resolutionNote: null,
        },
      })
      .returning({ id: failedJobs.id, retryCount: failedJobs.retryCount });
    if (saved && prev?.status === "retrying") {
      await recordAudit(tx, {
        ...auditActor(scope),
        action: "job.retry_failed_again",
        entity: "failed_job",
        entityId: saved.id,
        meta: { queue: row.queue, job: row.jobName, retryCount: saved.retryCount },
      });
    }
  });
}

/** Records a heartbeat now with a measurement (a sweep's run time in ms, P1-13 runtime alarm). */
export async function recordHeartbeat(
  scope: SystemScope,
  name: string,
  value: number,
): Promise<void> {
  await poolFor(scope)
    .insert(jobHeartbeats)
    .values({ name, lastRunAt: sql`now()`, value })
    .onConflictDoUpdate({ target: jobHeartbeats.name, set: { lastRunAt: sql`now()`, value } });
}

/** Records that a scheduled job ran now (health check / admin System page). */
export async function touchHeartbeat(scope: SystemScope, name: string): Promise<void> {
  await poolFor(scope)
    .insert(jobHeartbeats)
    .values({ name, lastRunAt: sql`now()` })
    .onConflictDoUpdate({ target: jobHeartbeats.name, set: { lastRunAt: sql`now()` } });
}

/**
 * A job's time watermark in `job_cursors` (P4-10, FOLLOWUPS L302): where its last completed run got to, so the next
 * run carries on from there instead of a fixed window. Null when the job has never completed a run.
 */
export async function readJobWatermark(scope: SystemScope, name: string): Promise<Date | null> {
  const [row] = await poolFor(scope)
    .select({ at: jobCursors.afterAt })
    .from(jobCursors)
    .where(eq(jobCursors.name, name));
  return row?.at ?? null;
}

/** Saves a job's time watermark after a completed run (see `readJobWatermark`). */
export async function saveJobWatermark(scope: SystemScope, name: string, at: Date): Promise<void> {
  await poolFor(scope)
    .insert(jobCursors)
    .values({ name, afterAt: at })
    .onConflictDoUpdate({ target: jobCursors.name, set: { afterAt: at } });
}
