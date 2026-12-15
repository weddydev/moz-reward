import "server-only";
import { sql } from "drizzle-orm";
import type { SystemScope } from "@/server/authz/scope";
import { withScope } from "./_base";

/** The monthly-partitioned tables (ARCHITECTURE §4): `notifications` (P1-10, 0027) and `audit_logs` (P2-13, 0077). */
export type PartitionedTable = "notifications" | "audit_logs";

const PARENT = {
  notifications: sql`'public.notifications'::regclass`,
  audit_logs: sql`'public.audit_logs'::regclass`,
} as const satisfies Record<PartitionedTable, unknown>;

/**
 * How many whole months after the current one already have a partition of `table` (health monitor; the alert fires
 * below 2). Read from the partitions' names, which the ensure functions build from the month (`<table>_YYYYMM`).
 */
export async function partitionMonthsAhead(
  scope: SystemScope,
  table: PartitionedTable,
): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ name: string }>(sql`
      SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = ${PARENT[table]}`),
  );
  const have = new Set([...rows].map((r) => r.name));
  const now = new Date();
  let ahead = 0;
  for (let i = 1; i <= 12; i++) {
    const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    const name = `${table}_${String(m.getUTCFullYear())}${String(m.getUTCMonth() + 1).padStart(2, "0")}`;
    if (!have.has(name)) break;
    ahead = i;
  }
  return ahead;
}

/** Creates this month's and the next `months` monthly `audit_logs` partitions if missing (worker only; 0077). */
export async function ensureAuditPartitions(scope: SystemScope, months: number): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ created: number }>(
      sql`SELECT public.ensure_audit_partitions(${months}) AS created`,
    ),
  );
  return [...rows][0]?.created ?? 0;
}

/** A month the audit retention drop left in place (drizzle/0141, C-300). */
export type RefusedAuditMonth = {
  month: string;
  reason: "not_exported" | "count_mismatch";
  rows: number;
  exported: number;
};

/**
 * Drops up to `max` whole `audit_logs` months past 2 years, each only once the hourly export's watermark has reached
 * its upper bound and its row count equals what its batches exported (definer, drizzle/0141; C-300). Returns how many
 * went, and the first month that couldn't (the retention job alerts on it).
 */
export async function dropExpiredAuditPartitions(
  scope: SystemScope,
  max: number,
): Promise<{ dropped: number; refused: RefusedAuditMonth[] }> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ r: { dropped: number; refused: RefusedAuditMonth[] } }>(
      sql`SELECT public.drop_exported_audit_partitions(${max}) AS r`,
    ),
  );
  const r = [...rows][0]?.r;
  return { dropped: r?.dropped ?? 0, refused: r?.refused ?? [] };
}
