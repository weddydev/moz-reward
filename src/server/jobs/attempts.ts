import "server-only";
import { type Job, UnrecoverableError } from "bullmq";

/**
 * Whether this failure is the job's last (no retry follows): an UnrecoverableError, or its attempts are spent. The
 * dead-letter wrapper (worker.ts) and a handler that records its own failure state (P4-08: a fraud flag's
 * `action_failed`) read the same rule.
 */
export const isFinalAttempt = (job: Pick<Job, "attemptsMade" | "opts">, err: unknown): boolean =>
  err instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
