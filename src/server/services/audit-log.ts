import "server-only";
import { createHash } from "node:crypto";
import { auditEntry } from "@/lib/audit-catalog";
import {
  AUDIT_ACTOR_NAMES_MAX,
  AUDIT_EXPORT_MAX_DAYS,
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_PAGE_SIZE,
  type AuditFilterNote,
  type AuditFilters,
  type AuditSearchParams,
  auditFilterNames,
  auditRangeDays,
  canonicalAuditFilters,
  decodeAuditCursor,
  encodeAuditCursor,
  parseAuditFilters,
} from "@/lib/audit-log";
import { exportAuditMeta, viewerAuditMeta } from "@/lib/audit-mask";
import { CSV_BOM, csvRow } from "@/lib/csv";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { adminSnapshot, transaction } from "@/server/repos/_base";
import { readAdminTeam } from "@/server/repos/admin-team";
import {
  type AuditRow,
  countAuditRows,
  listAuditRows,
  readAuditActorNames,
} from "@/server/repos/audit-log";
import { limitOrThrow, userKey } from "@/server/security/rate-limit";
import { audit, scrubAuditMeta } from "./audit";

/*
 * The Audit log (P2-15, PRODUCT §16, SECURITY §12; plan docs/phases/P2-15-plan.md §3, §7–9). Admin owner only: the
 * route gate / requireAdminRole(['owner']), the check here, then RLS (`audit_logs_owner_read`, MEDIUM 1) and the
 * owner-only definers.
 *   - Viewer: 50 rows a page, keyset on (at, id); each page load is one `admin.read` (meta: the filter names used,
 *     never a value). Meta is scrubbed again at read and free text masked (MEDIUM 2).
 *   - Export: a CSV of at most 92 days and 100,000 rows, behind a fresh step-up bound to the exact filters (MEDIUM 2),
 *     5 an hour per owner (fail closed). Counted and streamed in one REPEATABLE READ READ ONLY snapshot (LOW 5); the
 *     `audit.export` row is committed after the count and before the first byte. Free text never leaves: each
 *     value is replaced by its placeholder.
 */

export const AUDIT_EXPORT_LIMIT = { max: 5, windowSec: 60 * 60 } as const;
/** Rows fetched per round inside the export's snapshot. */
export const AUDIT_EXPORT_BATCH = 1000;

export const AUDIT_LOG_MESSAGES = {
  tooLong: `Exports cover at most ${String(AUDIT_EXPORT_MAX_DAYS)} days. Narrow the date range and try again.`,
  noDates: "Choose the first and last day to export, then try again.",
  tooMany: `That range holds more than ${AUDIT_EXPORT_MAX_ROWS.toLocaleString("en-GB")} rows. Narrow the filters and try again.`,
  stepUp: "Please confirm it's you with your authenticator app first.",
} as const;

export const AUDIT_CSV_COLUMNS = [
  "at",
  "actor_id",
  "actor_role",
  "action",
  "entity",
  "entity_id",
  "meta",
] as const;

function requireOwner(scope: AdminScope): void {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
}

/** The SHA-256 the export's step-up grant is bound to. */
export const auditFiltersHash = (filters: AuditFilters): string =>
  createHash("sha256").update(canonicalAuditFilters(filters), "utf8").digest("hex");

/** The export's filters from its form or the step-up action: over 92 days is refused, never cut short. */
export function exportFilters(params: AuditSearchParams, now: Date): AuditFilters {
  const { filters } = parseAuditFilters(params, now);
  if (auditRangeDays(filters) > AUDIT_EXPORT_MAX_DAYS) {
    throw new AppError("VALIDATION", AUDIT_LOG_MESSAGES.tooLong);
  }
  return filters;
}

// ── Viewer ──────────────────────────────────────────────────────────────────────────────────────────────────

export type AuditLogRowView = {
  id: string;
  at: Date;
  actorId: string | null;
  /** "System", the account's name, "Former member" (erased) or "Unknown account". */
  actorName: string;
  actorRole: string;
  action: string;
  label: string;
  entity: string;
  entityId: string | null;
  /** Scrubbed again at read; free text masked. */
  meta: Record<string, unknown>;
};

export type AuditLogPage = {
  filters: AuditFilters;
  notes: AuditFilterNote[];
  rows: AuditLogRowView[];
  /** The next page's cursor, or null on the last page. */
  next: string | null;
  /** Whether this page was reached through a cursor (the page offers "Back to newest"). */
  paged: boolean;
  /** The team, for the actor filter. */
  team: { userId: string; name: string }[];
};

const nameOf = (
  id: string | null,
  names: Map<string, { name: string | null; erased: boolean }>,
): string => {
  if (id === null) return "System";
  const n = names.get(id);
  if (!n) return "Unknown account";
  return n.erased || n.name === null ? "Former member" : n.name;
};

/** One page of the Audit log (one `admin.read`). */
// admin-scope: the owner's Audit log, RLS owner only, audited in the same transaction
export async function readAuditLogPage(
  scope: AdminScope,
  params: AuditSearchParams,
  now: Date = new Date(),
): Promise<AuditLogPage> {
  requireOwner(scope);
  const { filters, notes } = parseAuditFilters(params, now);
  const rawCursor = Array.isArray(params["cursor"]) ? params["cursor"][0] : params["cursor"];
  const cursor = decodeAuditCursor(rawCursor);
  return transaction(scope, async (tx) => {
    const fetched = await listAuditRows(scope, tx, filters, cursor, AUDIT_PAGE_SIZE + 1);
    const rows = fetched.slice(0, AUDIT_PAGE_SIZE);
    const last = rows.at(-1);
    const next =
      fetched.length > AUDIT_PAGE_SIZE && last
        ? encodeAuditCursor({ at: last.atKey, id: last.id })
        : null;
    const ids = nameIds(rows);
    const names = new Map(
      (await readAuditActorNames(scope, tx, ids)).map((n) => [n.userId, n] as const),
    );
    const team = (await readAdminTeam(scope, tx))
      .filter((m) => m.active)
      .map((m) => ({ userId: m.userId, name: m.name }));
    await audit(tx, {
      actor: scope,
      action: "admin.read",
      entity: "audit_logs",
      meta: { reason: "audit_log", filters: auditFilterNames(filters), paged: cursor !== null },
    });
    return {
      filters,
      notes,
      rows: rows.map((r) => viewRow(r, names)),
      next,
      paged: cursor !== null,
      team,
    };
  });
}

/** The ids whose names the page needs: every actor, then the user a free-text row is about, at most 50. */
function nameIds(rows: readonly AuditRow[]): string[] {
  const ids = new Set<string>();
  for (const r of rows) if (r.actorId) ids.add(r.actorId);
  for (const r of rows) {
    if (ids.size >= AUDIT_ACTOR_NAMES_MAX) break;
    if (r.entity === "user" && r.entityId && auditEntry(r.action).freeText.length > 0) {
      ids.add(r.entityId);
    }
  }
  return [...ids].slice(0, AUDIT_ACTOR_NAMES_MAX);
}

function viewRow(
  r: AuditRow,
  names: Map<string, { name: string | null; erased: boolean }>,
): AuditLogRowView {
  const known = [r.actorId, r.entity === "user" ? r.entityId : null]
    .flatMap((id) => (id ? [names.get(id)?.name ?? null] : []))
    .filter((n): n is string => n !== null);
  return {
    id: r.id,
    at: r.at,
    actorId: r.actorId,
    actorName: nameOf(r.actorId, names),
    actorRole: r.actorRole,
    action: r.action,
    label: auditEntry(r.action).label,
    entity: r.entity,
    entityId: r.entityId,
    meta: viewerAuditMeta(r.action, r.meta, scrubAuditMeta, known),
  };
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────────────────

export type AuditExport = { fileName: string; rows: number; body: ReadableStream<Uint8Array> };

const csvLine = (r: AuditRow): string =>
  csvRow([
    r.at.toISOString(),
    r.actorId,
    r.actorRole,
    r.action,
    r.entity,
    r.entityId,
    JSON.stringify(exportAuditMeta(r.action, r.meta, scrubAuditMeta)),
  ]);

class ExportCancelled extends Error {}

/**
 * Opens the export's snapshot: resolves with the row count once counted; the rows stream only after `start()`
 * (after the caller's checks and audit row), and `stop()` ends the snapshot without a byte.
 */
function openSnapshot(
  scope: AdminScope,
  filters: AuditFilters,
): Promise<{ count: number; start: () => ReadableStream<Uint8Array>; stop: () => void }> {
  const encoder = new TextEncoder();
  return new Promise((resolveOpen, rejectOpen) => {
    let decide: (go: boolean) => void = () => undefined;
    const decided = new Promise<boolean>((r) => {
      decide = r;
    });
    let wake: (() => void) | null = null;
    let cancelled = false;
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
        pull() {
          wake?.();
          wake = null;
        },
        cancel() {
          cancelled = true;
          wake?.();
          wake = null;
        },
      },
      { highWaterMark: 2 },
    );
    const demand = (): Promise<void> =>
      controller && (controller.desiredSize ?? 0) > 0
        ? Promise.resolve()
        : new Promise((r) => {
            wake = r;
          });
    let opened = false;
    adminSnapshot(scope, async (tx) => {
      const count = await countAuditRows(scope, tx, filters);
      opened = true;
      resolveOpen({
        count,
        start: () => {
          decide(true);
          return stream;
        },
        stop: () => {
          decide(false);
        },
      });
      if (!(await decided)) return;
      controller?.enqueue(encoder.encode(CSV_BOM + csvRow([...AUDIT_CSV_COLUMNS])));
      let after: { at: string; id: string } | null = null;
      for (;;) {
        const rows = await listAuditRows(scope, tx, filters, after, AUDIT_EXPORT_BATCH);
        if (rows.length === 0) break;
        await demand();
        if (cancelled) throw new ExportCancelled();
        controller?.enqueue(encoder.encode(rows.map(csvLine).join("")));
        const last = rows.at(-1);
        if (!last || rows.length < AUDIT_EXPORT_BATCH) break;
        after = { at: last.atKey, id: last.id };
      }
      controller?.close();
    }).catch((err: unknown) => {
      if (!opened) {
        rejectOpen(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (err instanceof ExportCancelled) return;
      log().error({ err }, "audit export stream failed");
      try {
        controller?.error(err);
      } catch {
        // already closed or cancelled
      }
    });
  });
}

/**
 * The owner's CSV export for the filters in `params`: refused (nothing streamed) over 92 days, without a fresh
 * step-up for exactly these filters, over 5 an hour, or over 100,000 rows.
 */
// admin-scope: the owner's own export, audited (`audit.export`) before the first byte; RLS owner only
export async function exportAuditCsv(
  scope: AdminScope,
  input: { params: AuditSearchParams; sessionId: string | undefined; ip: string; now?: Date },
): Promise<AuditExport> {
  requireOwner(scope);
  if (!input.sessionId) throw new AppError("REAUTH_REQUIRED");
  const filters = exportFilters(input.params, input.now ?? new Date());
  await limitOrThrow({
    key: userKey("audit-export", scope.userId),
    ...AUDIT_EXPORT_LIMIT,
    onError: "closed",
  });
  const granted = await consumeStepUp({
    sessionId: input.sessionId,
    userId: scope.userId,
    filtersHash: auditFiltersHash(filters),
    purpose: "audit-export",
  });
  if (!granted) throw new AppError("MFA_REQUIRED", AUDIT_LOG_MESSAGES.stepUp);

  const snapshot = await openSnapshot(scope, filters);
  if (snapshot.count > AUDIT_EXPORT_MAX_ROWS) {
    snapshot.stop();
    throw new AppError("VALIDATION", AUDIT_LOG_MESSAGES.tooMany);
  }
  try {
    await transaction(scope, (tx) =>
      audit(tx, {
        actor: scope,
        action: "audit.export",
        entity: "audit_logs",
        meta: {
          from: filters.from,
          to: filters.to,
          days: auditRangeDays(filters),
          filters: auditFilterNames(filters),
          rows: snapshot.count,
        },
        ip: input.ip,
      }),
    );
  } catch (err) {
    snapshot.stop();
    throw err;
  }
  return {
    fileName: `moz-rewards-audit-${filters.from}-to-${filters.to}.csv`,
    rows: snapshot.count,
    body: snapshot.start(),
  };
}
