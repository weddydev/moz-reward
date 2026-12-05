/**
 * Background job bookkeeping (P0-04, ARCHITECTURE §6). `failed_jobs` is the dead-letter table shown in super
 * admin later: one row per job that exhausted its retries (payload redacted). `job_heartbeats` records the
 * last run of scheduled jobs for the health check and the admin System page.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";

/**
 * A dead letter's state (P2-15 step D, plan §4): `failed` (the worker wrote it), `retrying` (an admin owner asked for a
 * retry; the worker re-runs the BullMQ job), `succeeded` (the retried job completed), `discarded` (an admin owner
 * closed it). Only `failed` rows can be retried or discarded (`failed_job_request`, migration 0088).
 */
export const FAILED_JOB_STATUSES = ["failed", "retrying", "succeeded", "discarded"] as const;
export type FailedJobStatus = (typeof FAILED_JOB_STATUSES)[number];
export const failedJobStatus = pgEnum("failed_job_status", FAILED_JOB_STATUSES);

export const failedJobs = pgTable(
  "failed_jobs",
  {
    id: id(),
    queue: text().notNull(),
    jobName: text().notNull(),
    jobId: text().notNull(),
    /** Redacted copy of the payload (src/server/jobs/redact.ts): never personal data or secrets. */
    payload: jsonb().$type<unknown>().notNull(),
    error: text().notNull(),
    attempts: integer().notNull(),
    failedAt: tz().notNull().defaultNow(),
    /** Set when a retried job succeeds or an admin owner discards it. */
    resolvedAt: tz(),
    status: failedJobStatus().notNull().default("failed"),
    /** Retries an admin owner asked for; kept when the job fails again (the worker's replay guard, M6). */
    retryCount: integer().notNull().default(0),
    /** When the current retry was asked for (rows `retrying` over 6 h go back to `failed`). */
    retryingSince: tz(),
    /** The admin owner who last retried or discarded it (no foreign key: the row outlives team changes). */
    resolvedBy: uuid(),
    /** Why a retry ended without running ("Job data expired; discard it", "Retry didn't report back"). */
    resolutionNote: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("failed_jobs_queue_job_uq").on(t.queue, t.jobId),
    index("failed_jobs_unresolved_idx")
      .on(t.failedAt)
      .where(sql`${t.resolvedAt} IS NULL`),
    check("failed_jobs_attempts_positive", sql`${t.attempts} > 0`),
  ],
);

export const jobHeartbeats = pgTable("job_heartbeats", {
  name: text().primaryKey(),
  lastRunAt: tz().notNull(),
  /** A measurement some heartbeats carry (P0-15 D2): `backup:storage` bytes, `backup:key-expiry` epoch seconds. */
  value: bigint({ mode: "number" }),
  ...timestamps(),
});

/**
 * Where a long scan stopped (P2-C close, code review M4): the worker's own bookkeeping, so the next run carries on
 * instead of starting again (`retention:inactive-scan` = the last account the inactive-account review looked at).
 */
export const jobCursors = pgTable("job_cursors", {
  name: text().primaryKey(),
  afterAt: tz(),
  afterId: uuid(),
  ...timestamps(),
});

/**
 * Latest health snapshot (P0-13): one row, written by the worker's health monitor every minute, read by the
 * admin System page (admin owner only, RLS). Ids, counts and timings only — never personal data.
 */
export const opsSnapshot = pgTable(
  "ops_snapshot",
  {
    id: smallint().primaryKey().default(1),
    takenAt: tz().notNull(),
    data: jsonb().$type<unknown>().notNull(),
    ...timestamps(),
  },
  (t) => [check("ops_snapshot_single_row", sql`${t.id} = 1`)],
);
