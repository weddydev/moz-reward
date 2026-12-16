import "server-only";
import { sql } from "drizzle-orm";
import type { AuditExportRow } from "@/lib/audit-chain";
import type { SystemScope } from "@/server/authz/scope";
import { transaction, withScope, type Executor } from "./_base";

/**
 * P5-07 step C (SECURITY §12; plan rows 8–9; drizzle/0141): the audit export's reads and writes, as the worker. The
 * export runs one transaction per hour (`inExportTransaction`): the one-at-a-time lock, the bound, the rows, the batch
 * row. Times are read as text with microseconds: a JS Date would drop them, and the hash covers `at` exactly.
 */

/** The export's transaction-scoped advisory lock key (one export at a time per database, MED-6). */
const EXPORT_LOCK = sql`hashtextextended('moz:audit-export', 0)`;
const AT_TEXT = sql.raw(`to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

export type ExportBatch = {
  seq: number;
  chainId: string;
  fromAt: Date;
  toAt: Date;
  rowCount: number;
  prevHash: string;
  lastHash: string;
  objectKey: string;
  objectSha256: string;
};

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

function toBatch(r: Record<string, unknown>): ExportBatch {
  return {
    seq: Number(r.seq),
    chainId: String(r.chain_id),
    fromAt: asDate(r.from_at),
    toAt: asDate(r.to_at),
    rowCount: Number(r.row_count),
    prevHash: String(r.prev_hash),
    lastHash: String(r.last_hash),
    objectKey: String(r.object_key),
    objectSha256: String(r.object_sha256),
  };
}

/**
 * Runs `fn` in one worker transaction holding the export lock, or returns `null` without running it when another
 * export holds the lock (it is released when that transaction ends).
 */
export function inExportTransaction<T>(
  scope: SystemScope,
  fn: (q: Executor) => Promise<T>,
): Promise<T | null> {
  return transaction(scope, async (tx) => {
    const [got] = await tx.execute<{ ok: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(${EXPORT_LOCK}) AS ok`,
    );
    if (!got?.ok) return null;
    return fn(tx);
  });
}

/**
 * The database clock and the start of the oldest transaction open in this database other than the caller's own
 * (HIGH-1; client backends only: autovacuum writes no audit row). Needs pg_read_all_stats (drizzle/0141, bootstrap):
 * without it other roles' sessions show no xact_start. Read first in a transaction (the activity view is a snapshot
 * taken at its first read in a transaction).
 */
export async function exportClock(
  q: Executor,
): Promise<{ now: Date; oldestOpenXact: Date | null }> {
  const [r] = await q.execute<{ now: unknown; oldest: unknown }>(sql`
    SELECT clock_timestamp() AS now,
           (SELECT min(a.xact_start) FROM pg_stat_activity a
             WHERE a.datname = current_database() AND a.pid <> pg_backend_pid()
               AND a.backend_type = 'client backend' AND a.xact_start IS NOT NULL) AS oldest`);
  return { now: asDate(r?.now), oldestOpenXact: r?.oldest == null ? null : asDate(r.oldest) };
}

/** The newest batch (the watermark is its `toAt`), or null before the first export. */
export async function latestBatch(q: Executor): Promise<ExportBatch | null> {
  const [r] = await q.execute(sql`SELECT * FROM audit_export_batches ORDER BY seq DESC LIMIT 1`);
  return r ? toBatch(r) : null;
}

/** The `at` of the oldest audit row (the first export starts at its hour), or null when there is none. */
export async function oldestAuditAt(q: Executor): Promise<Date | null> {
  const [r] = await q.execute<{ at: unknown }>(sql`SELECT min(at) AS at FROM audit_logs`);
  return r?.at == null ? null : asDate(r.at);
}

/** One audit row as the export query returns it (every column as text). */
type AuditRowText = {
  id: string;
  at: string;
  actor_id: string | null;
  actor_role: string;
  action: string;
  entity: string;
  entity_id: string | null;
  meta: string;
  ip_hash: string | null;
};

/** Every stored column of the rows in `[from, to)`, in chain order. */
export async function auditRowsBetween(
  q: Executor,
  from: Date,
  to: Date,
): Promise<AuditExportRow[]> {
  const rows = await q.execute<AuditRowText>(sql`
    SELECT id::text AS id, ${AT_TEXT} AS at, actor_id::text AS actor_id, actor_role, action, entity, entity_id,
           meta::text AS meta, ip_hash
      FROM audit_logs
     WHERE at >= ${from.toISOString()}::timestamptz AND at < ${to.toISOString()}::timestamptz
     ORDER BY at, id`);
  return [...rows].map((r) => ({
    id: r.id,
    at: r.at,
    actorId: r.actor_id,
    actorRole: r.actor_role,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    meta: r.meta,
    ipHash: r.ip_hash,
  }));
}

/** Appends one batch (the 0141 trigger refuses anything that doesn't continue the newest exactly). */
export async function insertBatch(q: Executor, b: ExportBatch): Promise<void> {
  await q.execute(sql`
    INSERT INTO audit_export_batches
      (seq, chain_id, from_at, to_at, row_count, prev_hash, last_hash, object_key, object_sha256)
    VALUES (${b.seq}, ${b.chainId}::uuid, ${b.fromAt.toISOString()}::timestamptz,
            ${b.toAt.toISOString()}::timestamptz, ${b.rowCount}, ${b.prevHash}, ${b.lastHash}, ${b.objectKey},
            ${b.objectSha256})`);
}

/** Every batch in seq order (the verifier compares them with the bucket; never trusted as the proof). */
export async function allBatches(scope: SystemScope): Promise<ExportBatch[]> {
  const rows = await withScope(scope, (q) =>
    q.execute(sql`SELECT * FROM audit_export_batches ORDER BY seq`),
  );
  return [...rows].map(toBatch);
}

/**
 * The `[lower, upper)` bounds of every audit_logs partition (whole months, and any other range a test made), read
 * from the catalog like the retention definer does: an hour no partition covers can hold no row.
 */
export async function auditPartitionRanges(
  scope: SystemScope,
): Promise<{ lower: Date; upper: Date }[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ lower_at: unknown; upper_at: unknown }>(sql`
      SELECT b.lower_at, b.upper_at FROM (
        SELECT (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \\(''([^'']+)''\\) TO \\(''([^'']+)''\\)$'))[1]::timestamptz AS lower_at,
               (regexp_match(pg_get_expr(c.relpartbound, c.oid), '^FOR VALUES FROM \\(''([^'']+)''\\) TO \\(''([^'']+)''\\)$'))[2]::timestamptz AS upper_at
          FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
         WHERE i.inhparent = 'public.audit_logs'::regclass) b
       WHERE b.lower_at IS NOT NULL AND b.upper_at IS NOT NULL
       ORDER BY b.lower_at`),
  );
  return [...rows].map((r) => ({ lower: asDate(r.lower_at), upper: asDate(r.upper_at) }));
}

/** Audit rows written before `at` (verify: rows below the chain's first hour would be outside every object). */
export async function auditRowsBefore(scope: SystemScope, at: Date): Promise<number> {
  const [r] = await withScope(scope, (q) =>
    q.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM audit_logs WHERE at < ${at.toISOString()}::timestamptz`,
    ),
  );
  return r?.n ?? 0;
}

/** One hour's rows for the verifier, outside the export lock (a read; the rows below the watermark are final). */
export function auditRowsForVerify(
  scope: SystemScope,
  from: Date,
  to: Date,
): Promise<AuditExportRow[]> {
  return withScope(scope, (q) => auditRowsBetween(q, from, to));
}
