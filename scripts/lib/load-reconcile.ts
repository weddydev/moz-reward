/**
 * P5-11 "no lost jobs, no duplicate side effects" (docs/plans/p5-11.md): two readings of one environment, before and
 * after a load or restart run, compared. Pure, so the comparison runs on the laptop; the readings come from
 * scripts/lib/load-reconcile-db.ts. Counts, queue and job names, and outbox ids only.
 */
import type { QueueReading } from "./queue-lag-lines";

export type Snapshot = {
  v: 1;
  /** The database's clock. */
  takenAt: string;
  /** Which database: two environments are never compared. */
  database: string;
  /** With `--since`: the earlier reading's `takenAt`, which every `since…` count starts from. */
  since: string | null;
  outbox: {
    total: number;
    /** Not finished: waiting for the relay, dispatched, or parked until later. */
    open: number;
    pending: number;
    oldestPendingSec: number;
    deferred: number;
    completed: number;
    failed: number;
  };
  /** Dispatched over a minute ago, unfinished, not parked, and no such job in Redis. */
  missingJobs: { id: string; queue: string; jobName: string }[];
  queues: QueueReading[];
  failedJobsUnresolved: number;
  sinceStart: {
    /** Rows that existed at `since` and are still open, or finished after it. */
    earlierStillOpenOrFinishedSince: number;
    created: number;
    failed: number;
    /** Extra copies: the same notice to the same person, the same email or push job written twice. */
    duplicateNotices: number;
    duplicateSends: number;
  } | null;
  /** The nightly reconciliation's checks, run now and recorded nowhere. */
  integrity: { checked: number; issues: Record<string, number> };
};

/** Undispatched this long after a run = the relay isn't draining (RUNBOOK §1 `outbox.stale`). */
export const PENDING_LIMIT_SEC = 120;

export type Reconciliation = { mismatches: string[]; lines: string[] };

const total = (rows: readonly QueueReading[], key: "waiting" | "active" | "failed"): number =>
  rows.reduce((sum, q) => sum + q[key], 0);

export function snapshotLine(label: string, s: Snapshot): string {
  const o = s.outbox;
  return `${label} ${s.takenAt}: outbox total ${String(o.total)} open ${String(o.open)} pending ${String(o.pending)} deferred ${String(o.deferred)} completed ${String(o.completed)} failed ${String(o.failed)}; queues waiting ${String(total(s.queues, "waiting"))} active ${String(total(s.queues, "active"))} failed ${String(total(s.queues, "failed"))}; missing jobs ${String(s.missingJobs.length)}; integrity issues ${String(Object.values(s.integrity.issues).reduce((a, b) => a + b, 0))} over ${String(s.integrity.checked)} memberships`;
}

export function compareSnapshots(before: Snapshot, after: Snapshot): Reconciliation {
  if (before.database !== after.database) throw new Error("the readings are of two databases");
  const since = after.sinceStart;
  if (since === null || after.since !== before.takenAt)
    throw new Error("take the second reading with --since <the first one's takenAt>");
  if (Date.parse(after.takenAt) <= Date.parse(before.takenAt))
    throw new Error("the second reading is not later than the first");

  const mismatches: string[] = [];
  // Only finished rows are ever pruned, so a row open at the first reading is still open or finished since.
  const lost = before.outbox.open - since.earlierStillOpenOrFinishedSince;
  if (lost > 0) mismatches.push(`${String(lost)} outbox row(s) open before the run are gone`);
  if (after.missingJobs.length > 0) {
    const names = new Map<string, number>();
    for (const j of after.missingJobs)
      names.set(`${j.queue}:${j.jobName}`, (names.get(`${j.queue}:${j.jobName}`) ?? 0) + 1);
    mismatches.push(
      `${String(after.missingJobs.length)} dispatched job(s) are not in Redis (${[...names].map(([k, n]) => `${k} ${String(n)}`).join(", ")})`,
    );
  }
  if (after.outbox.pending > 0 && after.outbox.oldestPendingSec > PENDING_LIMIT_SEC)
    mismatches.push(
      `${String(after.outbox.pending)} outbox row(s) not dispatched, the oldest for ${String(after.outbox.oldestPendingSec)} s`,
    );
  if (since.failed > 0) mismatches.push(`${String(since.failed)} job(s) given up on since`);
  if (since.duplicateNotices > 0)
    mismatches.push(`${String(since.duplicateNotices)} notice(s) written twice`);
  if (since.duplicateSends > 0)
    mismatches.push(`${String(since.duplicateSends)} email or push job(s) written twice`);
  for (const [check, n] of Object.entries(after.integrity.issues)) {
    const had = before.integrity.issues[check] ?? 0;
    if (n > had)
      mismatches.push(`integrity ${check}: ${String(n)} issue(s), ${String(had)} before`);
  }

  // Still running is not lost: say so, and read again once drained.
  const busy = total(after.queues, "waiting") + total(after.queues, "active");
  return {
    mismatches,
    lines: [
      snapshotLine("before", before),
      snapshotLine("after ", after),
      `since: ${String(since.created)} outbox row(s) created, ${String(since.failed)} given up on, duplicate notices ${String(since.duplicateNotices)}, duplicate sends ${String(since.duplicateSends)}`,
      ...(busy > 0
        ? [
            `note: ${String(busy)} job(s) still waiting or running: read again when the queues are empty`,
          ]
        : []),
      ...mismatches.map((m) => `MISMATCH: ${m}`),
      mismatches.length === 0
        ? "reconcile: PASS"
        : `reconcile: FAIL (${String(mismatches.length)})`,
    ],
  };
}

/** A reading from its file; throws on anything that isn't one. */
export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Partial<Snapshot> | null;
  if (s?.v !== 1 || !s.takenAt || !s.database || !s.outbox || !s.integrity || !s.queues)
    throw new Error("not a load-reconcile reading");
  return s as Snapshot;
}

export type ReconcileArgs =
  { command: "read"; since: string | null } | { command: "compare"; before: string; after: string };

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/** `read [--since <takenAt>]` | `compare <before.json> <after.json>`. */
export function reconcileArgs(argv: readonly string[]): ReconcileArgs | { error: string } {
  const usage =
    "usage: load-reconcile read [--since <takenAt>] | compare <before.json> <after.json>";
  const [command, a, b, ...more] = argv;
  if (command === "read" && a === undefined) return { command, since: null };
  if (command === "read" && a === "--since" && b && ISO_RE.test(b) && more.length === 0)
    return { command, since: b };
  if (command === "compare" && a && b && more.length === 0) return { command, before: a, after: b };
  return { error: usage };
}
