import "server-only";
import { type SQL, sql } from "drizzle-orm";
import {
  AUDIT_ACTOR_NAMES_MAX,
  type AuditCursor,
  type AuditFilters,
  auditRangeBounds,
} from "@/lib/audit-log";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";

/**
 * The Audit log (P2-15, plan docs/phases/P2-15-plan.md §3; migration 0084). Full rows are readable by the web role
 * only for an active admin owner (RLS `audit_logs_owner_read`, design check MEDIUM 1); every read here runs inside the
 * caller's audited transaction (the page's `admin.read`, the export's REPEATABLE READ snapshot). Pages are keyed on
 * (at, id) newest first; `at` travels as text with its microseconds, so two rows in one millisecond never collide.
 */

export type AuditRow = {
  id: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string | null;
  meta: Record<string, unknown>;
  at: Date;
  /** `at` in UTC with microseconds: the keyset position. */
  atKey: string;
};

type RawRow = {
  id: string;
  actor_id: string | null;
  actor_role: string;
  action: string;
  entity: string;
  entity_id: string | null;
  meta: Record<string, unknown> | null;
  at: Date | string;
  at_key: string;
};

function where(filters: AuditFilters, cursor: AuditCursor | null): SQL {
  const { start, end } = auditRangeBounds(filters);
  const parts: SQL[] = [
    sql`l.at >= ${start.toISOString()}::timestamptz`,
    sql`l.at < ${end.toISOString()}::timestamptz`,
  ];
  if (filters.actor.kind === "system") parts.push(sql`l.actor_id IS NULL`);
  if (filters.actor.kind === "user") parts.push(sql`l.actor_id = ${filters.actor.id}::uuid`);
  if (filters.action) parts.push(sql`l.action = ${filters.action}`);
  if (filters.entity) parts.push(sql`l.entity = ${filters.entity}`);
  if (filters.entityId) parts.push(sql`l.entity_id = ${filters.entityId}`);
  if (cursor) parts.push(sql`(l.at, l.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`);
  return sql.join(parts, sql` AND `);
}

const toRow = (r: RawRow): AuditRow => ({
  id: r.id,
  actorId: r.actor_id,
  actorRole: r.actor_role,
  action: r.action,
  entity: r.entity,
  entityId: r.entity_id,
  meta: r.meta ?? {},
  at: r.at instanceof Date ? r.at : new Date(r.at),
  atKey: r.at_key,
});

/** Up to `limit` rows after `cursor` (newest first) inside the filters. */
export async function listAuditRows(
  scope: AdminScope,
  tx: Transaction,
  filters: AuditFilters,
  cursor: AuditCursor | null,
  limit: number,
): Promise<AuditRow[]> {
  // admin-scope: the owner's Audit log, inside the caller's audited read (RLS: owner only)
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<RawRow>(sql`
        SELECT l.id, l.actor_id, l.actor_role, l.action, l.entity, l.entity_id, l.meta, l.at,
               to_char(l.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at_key
          FROM public.audit_logs l
         WHERE ${where(filters, cursor)}
         ORDER BY l.at DESC, l.id DESC
         LIMIT ${limit}`),
    tx,
  );
  return [...rows].map(toRow);
}

/** How many rows the filters match (the export's cap check, in the export's snapshot). */
export async function countAuditRows(
  scope: AdminScope,
  tx: Transaction,
  filters: AuditFilters,
): Promise<number> {
  // admin-scope: the owner's export count, inside its REPEATABLE READ snapshot (RLS: owner only)
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM public.audit_logs l WHERE ${where(filters, null)}`,
      ),
    tx,
  );
  return row?.n ?? 0;
}

export type AuditActorName = { userId: string; name: string | null; erased: boolean };

/** Names of up to 50 actors (`audit_actor_names`, owner only; more is refused by the database, LOW 5). */
export async function readAuditActorNames(
  scope: AdminScope,
  tx: Transaction,
  ids: readonly string[],
): Promise<AuditActorName[]> {
  if (ids.length === 0) return [];
  if (ids.length > AUDIT_ACTOR_NAMES_MAX) {
    throw new Error(`readAuditActorNames: at most ${String(AUDIT_ACTOR_NAMES_MAX)} ids`);
  }
  // admin-scope: the owner's Audit log page, inside its audited read (definer refuses others)
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string; name: string | null; erased: boolean }>(
        sql`SELECT * FROM public.audit_actor_names(${`{${ids.join(",")}}`}::uuid[])`,
      ),
    tx,
  );
  return [...rows].map((r) => ({ userId: r.user_id, name: r.name, erased: r.erased }));
}
