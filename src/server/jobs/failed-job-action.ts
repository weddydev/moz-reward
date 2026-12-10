import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import {
  type FailedJobAction,
  markRetryUnavailable,
  readFailedJobState,
} from "@/server/repos/failed-jobs";
import { getQueue } from "./queues";
import type { Job } from "bullmq";

/**
 * The worker's side of an admin owner's retry or discard (P2-15 step D, plan §4; design check MEDIUM 6). Queued as
 * `scheduled:failed-job-action` in the transaction that moved the row (`failed_job_request`), with the admin's scope
 * (re-checked by the handler). Replay-safe: it acts only while the row is `retrying` (or `discarded`) with the
 * request's `retry_count`, so a replayed or duplicate outbox row (`pnpm relay --replay-since`) changes nothing.
 *
 * Retry re-runs the BullMQ job on its own queue with `resetAttemptsMade: false`: its attempts are spent, so a job
 * that fails again is dead-lettered at once (`recordFailedJob`: back to `failed`, attempts up). BullMQ keeps failed
 * jobs 7 days; after that the redacted payload can't be re-run, so the row goes back to `failed` with a note.
 *
 * A row the customer's erasure redacted after the retry request (the request refuses an erased row, M6) is never
 * re-run: BullMQ's copy still holds the original data. It goes back to `failed` with its own note, so the admin
 * discards it, which removes that copy (FOLLOWUPS P2-15 L-2).
 */

export const RETRY_UNAVAILABLE_NOTE = "Job data expired; discard it";
export const RETRY_ERASED_NOTE = "Job data erased; discard it";

/** The BullMQ calls it makes (injectable so a test can prove the options it passes). */
export type QueueJobs = { getJob: (queue: string, jobId: string) => Promise<Job | undefined> };

const bullmq: QueueJobs = {
  getJob: async (queue, jobId) => (await getQueue(queue).getJob(jobId)) ?? undefined,
};

export type FailedJobActionResult =
  | { done: "retried" | "discarded" | "removed-nothing" }
  | { skipped: "stale" | "already-queued" }
  | { unavailable: true }
  | { erased: true };

export async function runFailedJobAction(
  scope: SystemScope,
  payload: { failedJobId: string; action: FailedJobAction; retryCount: number },
  jobs: QueueJobs = bullmq,
): Promise<FailedJobActionResult> {
  const row = await readFailedJobState(scope, payload.failedJobId);
  const wanted = payload.action === "retry" ? "retrying" : "discarded";
  if (!row || row.status !== wanted || row.retryCount !== payload.retryCount) {
    log().info(
      { failedJobId: payload.failedJobId, action: payload.action },
      "failed-job action no longer matches its row (replay or duplicate): nothing done",
    );
    return { skipped: "stale" };
  }
  if (payload.action === "retry" && row.erased) {
    await markRetryUnavailable(scope, row.id, row.retryCount, RETRY_ERASED_NOTE);
    return { erased: true };
  }
  const job = await jobs.getJob(row.queue, row.jobId);
  if (payload.action === "discard") {
    if (job && (await job.getState()) === "failed") {
      await job.remove();
      return { done: "discarded" };
    }
    return { done: "removed-nothing" };
  }
  const state = job ? await job.getState() : "unknown";
  if (!job || state === "unknown") {
    await markRetryUnavailable(scope, row.id, row.retryCount, RETRY_UNAVAILABLE_NOTE);
    return { unavailable: true };
  }
  // Already waiting, running or done after an earlier delivery of this same request: the job is on its way.
  if (state !== "failed") return { skipped: "already-queued" };
  await job.retry("failed", { resetAttemptsMade: false });
  return { done: "retried" };
}
