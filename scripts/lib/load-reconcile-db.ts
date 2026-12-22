import "server-only";
import { sql } from "drizzle-orm";
import { systemScope } from "@/server/authz/scope";
import { dbAs } from "@/server/db/client";
import { queueStats } from "@/server/jobs/health-monitor";
import { getQueue } from "@/server/jobs/queues";
import { findIntegrityIssues } from "@/server/services/integrity-checks";
import type { Snapshot } from "./load-reconcile";

/** A job handed to Redis this recently may simply not be there yet. */
const DISPATCH_GRACE_SEC = 60;
/** Open dispatched rows looked up in Redis at most; more than this is reported as an error, never cut short. */
const MAX_LOOKUPS = 20_000;

type Row = Record<string, string | number | null>;

/**
 * One reading (scripts/lib/load-reconcile.ts). Changes nothing: every query here runs in a READ ONLY transaction as
 * moz_worker, Redis is only read, and the integrity checks record nothing (`findIntegrityIssues`).
 */
export async function readSnapshot(since: string | null): Promise<Snapshot> {
  const db = dbAs("system");
  const { row, open, sinceRow } = await db.transaction(
    async (tx) => {
      const [row] = [
        ...(await tx.execute<Row>(sql`
          SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS taken_at,
                 current_database() AS database,
                 count(*) AS total,
                 count(*) FILTER (WHERE completed_at IS NULL AND failed_at IS NULL) AS open,
                 count(*) FILTER (WHERE dispatched_at IS NULL) AS pending,
                 coalesce(extract(epoch FROM now() - min(created_at) FILTER (WHERE dispatched_at IS NULL)), 0)::int AS oldest_pending,
                 count(*) FILTER (WHERE completed_at IS NULL AND failed_at IS NULL AND deferred_until > now()) AS deferred,
                 count(*) FILTER (WHERE completed_at IS NOT NULL) AS completed,
                 count(*) FILTER (WHERE completed_at IS NULL AND failed_at IS NOT NULL) AS failed,
                 (SELECT count(*) FROM failed_jobs WHERE resolved_at IS NULL) AS failed_jobs
            FROM outbox`)),
      ];
      const open = [
        ...(await tx.execute<{ id: string; queue: string; job_name: string }>(sql`
          SELECT id, queue, job_name FROM outbox
           WHERE dispatched_at < now() - make_interval(secs => ${DISPATCH_GRACE_SEC})
             AND completed_at IS NULL AND failed_at IS NULL
             AND (deferred_until IS NULL OR deferred_until <= now())
           ORDER BY dispatched_at, id LIMIT ${MAX_LOOKUPS + 1}`)),
      ];
      const [sinceRow] =
        since === null
          ? [null]
          : [
              ...(await tx.execute<Row>(sql`
                WITH t AS (SELECT ${since}::timestamptz AS at)
                SELECT
                  (SELECT count(*) FROM outbox, t WHERE created_at <= t.at
                      AND ((completed_at IS NULL AND failed_at IS NULL) OR completed_at > t.at OR failed_at > t.at)) AS earlier,
                  (SELECT count(*) FROM outbox, t WHERE created_at > t.at) AS created,
                  (SELECT count(*) FROM outbox, t WHERE completed_at IS NULL AND failed_at > t.at) AS failed,
                  (SELECT coalesce(sum(n - 1), 0) FROM (
                     SELECT count(*) AS n FROM notifications, t WHERE created_at > t.at
                      GROUP BY user_id, shop_id, type, payload HAVING count(*) > 1) d) AS notices,
                  (SELECT coalesce(sum(n - 1), 0) FROM (
                     SELECT count(*) AS n FROM outbox, t WHERE created_at > t.at
                        AND (queue = 'email' OR (queue = 'notifications' AND job_name IN ('push', 'push-system')))
                      GROUP BY queue, job_name, payload HAVING count(*) > 1) d) AS sends`)),
            ];
      return { row, open, sinceRow };
    },
    { accessMode: "read only" },
  );
  if (!row) throw new Error("load-reconcile: no counts");
  if (open.length > MAX_LOOKUPS)
    throw new Error(`load-reconcile: over ${String(MAX_LOOKUPS)} unfinished jobs: let them drain`);

  const candidates: typeof open = [];
  for (const o of open)
    if ((await getQueue(o.queue).getJobState(o.id)) === "unknown") candidates.push(o);
  // A job that finished between the two reads has left Redis too: only a row still open now is missing.
  const stillOpen = new Set(
    candidates.length === 0
      ? []
      : [
          ...(await db.execute<{ id: string }>(sql`
            SELECT id FROM outbox WHERE completed_at IS NULL AND failed_at IS NULL
               AND id = ANY (string_to_array(${candidates.map((c) => c.id).join(",")}, ',')::uuid[])`)),
        ].map((r) => r.id),
  );
  const integrity = await findIntegrityIssues(systemScope("load-reconcile cli"));
  const n = (v: string | number | null | undefined): number => Number(v ?? 0);
  return {
    v: 1,
    takenAt: String(row.taken_at),
    database: String(row.database),
    since,
    outbox: {
      total: n(row.total),
      open: n(row.open),
      pending: n(row.pending),
      oldestPendingSec: n(row.oldest_pending),
      deferred: n(row.deferred),
      completed: n(row.completed),
      failed: n(row.failed),
    },
    missingJobs: candidates
      .filter((c) => stillOpen.has(c.id))
      .map((c) => ({ id: c.id, queue: c.queue, jobName: c.job_name })),
    queues: await queueStats(new Date()),
    failedJobsUnresolved: n(row.failed_jobs),
    sinceStart: sinceRow
      ? {
          earlierStillOpenOrFinishedSince: n(sinceRow.earlier),
          created: n(sinceRow.created),
          failed: n(sinceRow.failed),
          duplicateNotices: n(sinceRow.notices),
          duplicateSends: n(sinceRow.sends),
        }
      : null,
    integrity: {
      checked: integrity.checkedMemberships,
      issues: Object.fromEntries([...integrity.found].map(([check, i]) => [check, i.length])),
    },
  };
}
