import "server-only";
import { and, desc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import type { FraudPendingResolution, FraudResolution } from "@/lib/fraud/flags";
import type { PageCursor } from "@/lib/page-cursor";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  auditLogs,
  fraudFlags,
  gameSessions,
  ledgerEntries,
  receipts,
  shops,
  shopStaff,
} from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * The fraud monitor's reads and writes (P4-08 plan §4; design check M7, M8). Admin functions run as moz_app under the
 * admin's scope: the flag policy shows flags to the admin owner, support and moderator only, and the column grants +
 * `fraud_flags_resolve_guard` decide which resolutions each role may set. Worker functions run as moz_worker (system
 * scope): the guard lets it only finish or fail a pending action. Nothing here takes a target id from a caller: the
 * services read the flag first and pass its own columns.
 */

export type FlagStatus = (typeof fraudFlags.$inferSelect)["status"];
export type FlagSeverity = (typeof fraudFlags.$inferSelect)["severity"];

export type MonitorFlag = {
  id: string;
  rule: string;
  entity: string;
  entityId: string;
  details: Record<string, string | number>;
  status: FlagStatus;
  severity: FlagSeverity;
  shopId: string | null;
  subjectUserId: string | null;
  staffUserId: string | null;
  resolution: FraudResolution | null;
  failedResolution: FraudResolution | null;
  resolvedBy: string | null;
  contactMessage: string | null;
  createdAt: Date;
  closedAt: Date | null;
};

const FLAG_COLUMNS = {
  id: fraudFlags.id,
  rule: fraudFlags.rule,
  entity: fraudFlags.entity,
  entityId: fraudFlags.entityId,
  details: fraudFlags.details,
  status: fraudFlags.status,
  severity: fraudFlags.severity,
  shopId: fraudFlags.shopId,
  subjectUserId: fraudFlags.subjectUserId,
  staffUserId: fraudFlags.staffUserId,
  resolution: fraudFlags.resolution,
  failedResolution: fraudFlags.failedResolution,
  resolvedBy: fraudFlags.resolvedBy,
  contactMessage: fraudFlags.contactMessage,
  createdAt: fraudFlags.createdAt,
  closedAt: fraudFlags.closedAt,
};

export type MonitorFilters = {
  status: FlagStatus;
  severity?: FlagSeverity | undefined;
  rule?: string | undefined;
  shopId?: string | undefined;
  /** Instants (the service turns UK days into them): `from` inclusive, `before` exclusive. */
  from?: Date | undefined;
  before?: Date | undefined;
  after?: PageCursor | null | undefined;
};

export type MonitorListItem = MonitorFlag & { shopName: string | null; cursorAt: string };

/** One page of flags, newest first (keyset on `(created_at, id)`; the status-leading index serves it). */
export async function listMonitorFlags(
  scope: AdminScope,
  f: MonitorFilters,
  limit: number,
  tx: Transaction,
): Promise<MonitorListItem[]> {
  const where: SQL[] = [eq(fraudFlags.status, f.status)];
  if (f.severity) where.push(eq(fraudFlags.severity, f.severity));
  if (f.rule) where.push(eq(fraudFlags.rule, f.rule));
  if (f.shopId) where.push(eq(fraudFlags.shopId, f.shopId));
  if (f.from) where.push(gte(fraudFlags.createdAt, f.from));
  if (f.before) where.push(lt(fraudFlags.createdAt, f.before));
  if (f.after)
    where.push(
      sql`(${fraudFlags.createdAt}, ${fraudFlags.id}) < (${f.after.at}::timestamptz, ${f.after.id}::uuid)`,
    );
  // admin-scope: the monitor's queue, read inside the service's adminRead transaction (audited per page, M1)
  return withScope(
    scope,
    (q) =>
      q
        .select({
          ...FLAG_COLUMNS,
          shopName: sql<string | null>`coalesce(${shops.tradingName}, ${shops.name})`,
          cursorAt: sql<string>`${fraudFlags.createdAt}::text`,
        })
        .from(fraudFlags)
        .leftJoin(shops, eq(shops.id, fraudFlags.shopId))
        .where(and(...where))
        .orderBy(desc(fraudFlags.createdAt), desc(fraudFlags.id))
        .limit(limit),
    tx,
  );
}

export type MonitorFlagDetail = MonitorFlag & {
  shopName: string | null;
  /** The receipt's number and whether it has its reversal row (receipt flags only). */
  receiptNumber: number | null;
  receiptReversed: boolean;
  /** The flag's subject holds a team row at any shop (active or not): not a customer to suspend. */
  subjectOnTeam: boolean;
};

/** One flag with its shop's name and, for a receipt flag, the receipt's number and reversal state. */
export async function readMonitorFlag(
  scope: AdminScope,
  flagId: string,
  tx: Transaction,
): Promise<MonitorFlagDetail | null> {
  // admin-scope: one flag the monitor's admin opened, inside the service's adminRead transaction (audited, M1)
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          ...FLAG_COLUMNS,
          shopName: sql<string | null>`coalesce(${shops.tradingName}, ${shops.name})`,
          receiptNumber: receipts.number,
          receiptReversed: sql<boolean>`EXISTS (SELECT 1 FROM ${ledgerEntries}
            WHERE ${ledgerEntries.receiptId} = ${fraudFlags.entityId} AND ${ledgerEntries.type} = 'reversal')`,
          subjectOnTeam: sql<boolean>`EXISTS (SELECT 1 FROM ${shopStaff}
            WHERE ${shopStaff.userId} = ${fraudFlags.subjectUserId})`,
        })
        .from(fraudFlags)
        .leftJoin(shops, eq(shops.id, fraudFlags.shopId))
        .leftJoin(
          receipts,
          and(eq(fraudFlags.entity, "receipt"), eq(receipts.id, fraudFlags.entityId)),
        )
        .where(eq(fraudFlags.id, flagId))
        .limit(1),
    tx,
  );
  if (!row) return null;
  return {
    ...(row as MonitorFlag & { shopName: string | null }),
    receiptNumber: row.receiptNumber,
    receiptReversed: row.entity === "receipt" && row.receiptReversed,
    subjectOnTeam: row.subjectOnTeam,
  };
}

/** The flag, row-locked for the admin's action (null when the admin can't see it). */
export async function lockMonitorFlag(
  scope: AdminScope,
  flagId: string,
  tx: Transaction,
): Promise<MonitorFlag | null> {
  // admin-scope: the one flag this audited action changes, locked for its transaction
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(FLAG_COLUMNS)
        .from(fraudFlags)
        .where(eq(fraudFlags.id, flagId))
        .limit(1)
        .for("update"),
    tx,
  );
  return (row as MonitorFlag | undefined) ?? null;
}

/**
 * The admin's resolution, compare-and-set on the flag's current state (`open`, or `action_failed` for a retry): the
 * guard checks the transition and the role again. False when another admin got there first.
 */
export async function resolveMonitorFlag(
  scope: AdminScope,
  flagId: string,
  from: { status: FlagStatus; resolution: FraudResolution | null },
  set: { status: FlagStatus; resolution: FraudResolution; contactMessage?: string },
  tx: Transaction,
): Promise<boolean> {
  // admin-scope: the audited resolution of the one flag locked above
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(fraudFlags)
        .set({
          status: set.status,
          resolution: set.resolution,
          resolvedBy: scope.userId,
          ...(set.contactMessage === undefined ? {} : { contactMessage: set.contactMessage }),
        })
        .where(
          and(
            eq(fraudFlags.id, flagId),
            eq(fraudFlags.status, from.status),
            from.resolution === null
              ? sql`${fraudFlags.resolution} IS NULL`
              : eq(fraudFlags.resolution, from.resolution),
          ),
        )
        .returning({ id: fraudFlags.id }),
    tx,
  );
  return rows.length === 1;
}

/** A user's team row at one shop as an admin reads it (the staff-suspension fit check). */
export async function readTeamRowForAdmin(
  scope: AdminScope,
  shopId: string,
  userId: string,
  tx: Transaction,
): Promise<{ role: "owner" | "staff"; active: boolean } | null> {
  // admin-scope: the flag's own shop and team member, read for this audited action's fit check
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ role: shopStaff.role, active: shopStaff.active })
        .from(shopStaff)
        .where(and(eq(shopStaff.shopId, shopId), eq(shopStaff.userId, userId)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** Whether a user holds a team row at any shop, active or not (the customer-suspension fit check). */
export async function onAnyTeamForAdmin(
  scope: AdminScope,
  userId: string,
  tx: Transaction,
): Promise<boolean> {
  // admin-scope: the flag's own subject, read for this audited action's fit check
  const [row] = await withScope(
    scope,
    (q) =>
      q.select({ id: shopStaff.id }).from(shopStaff).where(eq(shopStaff.userId, userId)).limit(1),
    tx,
  );
  return row !== undefined;
}

/** A game session's owner and status as an admin reads it (the void fit check). */
export async function readGameSessionForAdmin(
  scope: AdminScope,
  sessionId: string,
  tx: Transaction,
): Promise<{ userId: string; status: string } | null> {
  // admin-scope: the flag's own game session, read for this audited action's fit check
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ userId: gameSessions.userId, status: gameSessions.status })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** Whether this admin's own scope still shows the flag (the worker's re-check before it acts, M7). */
export async function adminSeesFlag(scope: AdminScope, flagId: string): Promise<boolean> {
  // admin-scope: the asking admin's own visibility of the one flag a job names (no data returned)
  const [row] = await withScope(scope, (q) =>
    q.select({ id: fraudFlags.id }).from(fraudFlags).where(eq(fraudFlags.id, flagId)).limit(1),
  );
  return row !== undefined;
}

/** The admin's live monitor role (null: no longer an active admin of the monitor). The worker's re-check. */
export async function liveMonitorRole(scope: AdminScope): Promise<string | null> {
  // admin-scope: the caller's own live role, no shop data
  const rows = await withScope(scope, (q) =>
    q.execute<{ role: string | null }>(sql`SELECT public.app_admin_role()::text AS role`),
  );
  return rows[0]?.role ?? null;
}

// ── worker (moz_worker): finish or fail what an admin asked for ─────────────────────────────────────────────────

/** The flag, row-locked for the worker's action. */
export async function lockFlagForWorker(
  scope: SystemScope,
  flagId: string,
  tx: Transaction,
): Promise<MonitorFlag | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(FLAG_COLUMNS)
        .from(fraudFlags)
        .where(eq(fraudFlags.id, flagId))
        .limit(1)
        .for("update"),
    tx,
  );
  return (row as MonitorFlag | undefined) ?? null;
}

/**
 * The preset reason the admin gave when asking for the reversal: it rides in that request's audit row (plan §4), so
 * the job's payload stays `{ flagId }`. The latest request wins (a retry asks again with the same row's reason).
 */
export async function requestedReversalReason(
  scope: SystemScope,
  flagId: string,
  tx: Transaction,
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ reason: sql<string | null>`${auditLogs.meta}->>'reason'` })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entity, "fraud_flag"),
            eq(auditLogs.entityId, flagId),
            eq(auditLogs.action, "fraud_flag.reverse"),
          ),
        )
        .orderBy(desc(auditLogs.at))
        .limit(1),
    tx,
  );
  return row?.reason ?? null;
}

/** Pending → its outcome or `action_failed` (the guard allows nothing else to the worker). */
export async function finishFlagAction(
  scope: SystemScope,
  flagId: string,
  from: FraudPendingResolution,
  to: FraudResolution,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(fraudFlags)
        .set({ resolution: to })
        .where(and(eq(fraudFlags.id, flagId), eq(fraudFlags.resolution, from)))
        .returning({ id: fraudFlags.id }),
    tx,
  );
  return rows.length === 1;
}

/** The flagged member's team row at the flag's shop, locked (the worker's re-check before deactivating). */
export async function lockTeamRowForWorker(
  scope: SystemScope,
  shopId: string,
  userId: string,
  tx: Transaction,
): Promise<{ id: string; role: "owner" | "staff"; active: boolean } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ id: shopStaff.id, role: shopStaff.role, active: shopStaff.active })
        .from(shopStaff)
        .where(and(eq(shopStaff.shopId, shopId), eq(shopStaff.userId, userId)))
        .limit(1)
        .for("update"),
    tx,
  );
  return row ?? null;
}

/**
 * Deactivates one staff (never owner) row. Migration 0006's trigger ends every session of that user in the same
 * transaction, and roles are read fresh on every request (authz/principal.ts), so the next approval is refused (S6).
 */
export async function deactivateTeamRow(
  scope: SystemScope,
  staffRowId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(shopStaff)
        .set({ active: false, updatedAt: sql`now()` })
        .where(
          and(
            eq(shopStaff.id, staffRowId),
            eq(shopStaff.role, "staff"),
            eq(shopStaff.active, true),
          ),
        )
        .returning({ id: shopStaff.id }),
    tx,
  );
  return rows.length === 1;
}

/** The shop's active owners (the notices' recipients). */
export async function activeOwnersForWorker(
  scope: SystemScope,
  shopId: string,
  tx: Transaction,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ userId: shopStaff.userId })
        .from(shopStaff)
        .where(
          and(
            eq(shopStaff.shopId, shopId),
            eq(shopStaff.role, "owner"),
            eq(shopStaff.active, true),
          ),
        ),
    tx,
  );
  return rows.map((r) => r.userId);
}

/** A receipt's number (the contact notice names it; nothing else of the receipt reaches the shop). */
export async function receiptNumberForWorker(
  scope: SystemScope,
  receiptId: string,
  tx: Transaction,
): Promise<number | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ number: receipts.number })
        .from(receipts)
        .where(eq(receipts.id, receiptId))
        .limit(1),
    tx,
  );
  return row?.number ?? null;
}

/** A game session's owner and status, locked (the void's re-check). */
export async function lockGameSessionForWorker(
  scope: SystemScope,
  sessionId: string,
  tx: Transaction,
): Promise<{ id: string; userId: string; status: string } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ id: gameSessions.id, userId: gameSessions.userId, status: gameSessions.status })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId))
        .limit(1)
        .for("update"),
    tx,
  );
  return row ?? null;
}

/** C-307: the void definer (owner moz_game): off the board, the player's best recomputed. False = not scored. */
export async function voidGameSession(
  scope: SystemScope,
  sessionId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ voided: boolean }>(
        sql`SELECT public.game_session_void(${sessionId}::uuid) AS voided`,
      ),
    tx,
  );
  return rows[0]?.voided === true;
}
