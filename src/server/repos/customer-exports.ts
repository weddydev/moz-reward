import "server-only";
import { and, count, desc, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { CustomerExportRow } from "@/lib/customer-export";
import type { ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { customerExports, shops, shopStaff } from "@/server/db/schema";
import { poolFor, withScope } from "./_base";

/**
 * Customer CSV exports (P2-03; design check 29 Nov in the P2-03 brief). The web side (moz_app, RLS: the shop's
 * owners only, 0040) requests one, reads its state and stamps the download; the worker (moz_worker) reads the
 * rows to export, finishes or fails the job and sweeps files after 24 hours. The shop always comes from the
 * export row or the scope, never from a payload.
 */

export type ExportStatus = "pending" | "ready" | "failed";

export type ExportRecord = {
  id: string;
  shopId: string;
  requestedBy: string;
  status: ExportStatus;
  requestedAt: Date;
  finishedAt: Date | null;
  rowCount: number | null;
  fileKey: string | null;
  failure: string | null;
  downloadedAt: Date | null;
};

const RECORD = {
  id: customerExports.id,
  shopId: customerExports.shopId,
  requestedBy: customerExports.requestedBy,
  status: customerExports.status,
  requestedAt: customerExports.requestedAt,
  finishedAt: customerExports.finishedAt,
  rowCount: customerExports.rowCount,
  fileKey: customerExports.fileKey,
  failure: customerExports.failure,
  downloadedAt: customerExports.downloadedAt,
};

/** The one place an export's file lives in the private bucket, built from the row (never from input). */
export const customerExportKey = (row: { id: string; shopId: string }): string =>
  `exports/${row.shopId}/${row.id}.csv`;

// ── Web side (the scoped shop's owners, RLS) ────────────────────────────────────────────────────────────────

/** Exports the shop requested at or after `since` (any state): the daily allowance. */
export async function countExportsSince(
  scope: ShopScope,
  since: Date,
  tx?: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: count() })
        .from(customerExports)
        .where(
          and(eq(customerExports.shopId, scope.shopId), gte(customerExports.requestedAt, since)),
        ),
    tx,
  );
  return row?.n ?? 0;
}

/** The shop's export still being prepared, if any (at most one: `customer_exports_one_open_uq`). */
export async function readOpenExport(
  scope: ShopScope,
  tx?: Transaction,
): Promise<ExportRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(customerExports)
        .where(and(eq(customerExports.shopId, scope.shopId), eq(customerExports.status, "pending")))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** A pending export in the caller's name. A second open one raises 23505 (the partial unique index). */
export async function insertPendingExport(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.insert(customerExports).values({ id, shopId: scope.shopId, requestedBy: scope.userId }),
    tx,
  );
}

/** One of the shop's exports by id, or null (another shop's, or none). */
export async function readExport(
  scope: ShopScope,
  id: string,
  tx?: Transaction,
): Promise<ExportRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(customerExports)
        .where(and(eq(customerExports.id, id), eq(customerExports.shopId, scope.shopId)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** The shop's most recent export, for the page's export button state. */
export async function readLatestExport(scope: ShopScope): Promise<ExportRecord | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select(RECORD)
      .from(customerExports)
      .where(eq(customerExports.shopId, scope.shopId))
      .orderBy(desc(customerExports.requestedAt))
      .limit(1),
  );
  return row ?? null;
}

/** Stamps the download (the 0040 guard allows only this change, on a ready export that still has its file). */
export async function stampExportDownloaded(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(customerExports)
        .set({ downloadedAt: sql`now()` })
        .where(
          and(
            eq(customerExports.id, id),
            eq(customerExports.shopId, scope.shopId),
            eq(customerExports.status, "ready"),
            isNotNull(customerExports.fileKey),
          ),
        )
        .returning({ id: customerExports.id }),
    tx,
  );
  return rows.length === 1;
}

// ── Worker side (moz_worker) ────────────────────────────────────────────────────────────────────────────────

export async function readExportForJob(
  scope: SystemScope,
  id: string,
): Promise<ExportRecord | null> {
  const [row] = await poolFor(scope)
    .select(RECORD)
    .from(customerExports)
    .where(eq(customerExports.id, id))
    .limit(1);
  return row ?? null;
}

/** Whether `userId` is still an active owner of `shopId` (read when the job runs, not when it was queued). */
export async function isActiveOwner(
  scope: SystemScope,
  shopId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await poolFor(scope)
    .select({ id: shopStaff.id })
    .from(shopStaff)
    .where(
      and(
        eq(shopStaff.shopId, shopId),
        eq(shopStaff.userId, userId),
        eq(shopStaff.role, "owner"),
        eq(shopStaff.active, true),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The shop's country, from its row (DI-03: the file's spend column is in its currency). */
export async function exportShopCountry(scope: SystemScope, shopId: string): Promise<string> {
  const [row] = await poolFor(scope)
    .select({ country: shops.country })
    .from(shops)
    .where(eq(shops.id, shopId as ShopId))
    .limit(1);
  return row?.country ?? "GB";
}

export type ExportCursor = { joinedAt: Date; id: string };

/**
 * One batch of the shop's active members (not left, not erased), newest joined first, keyset on
 * `memberships_shop_joined_idx`. Spend = approved requests whose receipt has no reversal (the directory's rule).
 */
export async function exportBatch(
  scope: SystemScope,
  shopId: string,
  after: ExportCursor | null,
  limit: number,
): Promise<Array<CustomerExportRow & { cursor: ExportCursor }>> {
  const rows = await poolFor(scope).execute<{
    id: string;
    full_name: string | null;
    joined_at: string | Date;
    purchase_count: number;
    last_visit_at: string | Date | null;
    birthday_day: number | null;
    birthday_month: number | null;
    spend: string | number;
  }>(sql`
    SELECT m.id, p.full_name, m.joined_at, m.purchase_count, m.last_visit_at, p.birthday_day, p.birthday_month,
           (SELECT coalesce(sum(r.amount_pence), 0)::bigint FROM point_requests r
             WHERE r.membership_id = m.id AND r.status = 'approved' AND r.amount_pence IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM receipts rc
                               JOIN ledger_entries l ON l.receipt_id = rc.id AND l.type = 'reversal'
                               WHERE rc.request_id = r.id)) AS spend
      FROM memberships m
      JOIN customer_profiles p ON p.user_id = m.user_id AND p.erased_at IS NULL
     WHERE m.shop_id = ${shopId}::uuid AND m.left_at IS NULL
       ${after ? sql`AND (m.joined_at, m.id) < (${after.joinedAt.toISOString()}::timestamptz, ${after.id}::uuid)` : sql``}
     ORDER BY m.joined_at DESC, m.id DESC
     LIMIT ${limit}`);
  const toDate = (v: string | Date): Date => (v instanceof Date ? v : new Date(v));
  return [...rows].map((r) => ({
    name: r.full_name,
    joinedAt: toDate(r.joined_at),
    visits: r.purchase_count,
    lastVisitAt: r.last_visit_at === null ? null : toDate(r.last_visit_at),
    totalSpendPence: Number(r.spend),
    birthdayDay: r.birthday_day,
    birthdayMonth: r.birthday_month,
    cursor: { joinedAt: toDate(r.joined_at), id: r.id },
  }));
}

/** Pending → ready. False when the row was no longer pending (a sweep failed it, or a retry finished first). */
export async function finishExport(
  scope: SystemScope,
  row: { id: string; shopId: string },
  result: { rowCount: number; fileKey: string },
): Promise<boolean> {
  const updated = await poolFor(scope)
    .update(customerExports)
    .set({
      status: "ready",
      finishedAt: sql`now()`,
      rowCount: result.rowCount,
      fileKey: result.fileKey,
    })
    .where(
      and(
        eq(customerExports.id, row.id),
        eq(customerExports.shopId, row.shopId),
        eq(customerExports.status, "pending"),
      ),
    )
    .returning({ id: customerExports.id });
  return updated.length === 1;
}

/** Pending → failed with a short code (`^[a-z_]{1,40}$`). */
export async function failExport(
  scope: SystemScope,
  row: { id: string; shopId: string },
  code: string,
): Promise<boolean> {
  const updated = await poolFor(scope)
    .update(customerExports)
    .set({ status: "failed", finishedAt: sql`now()`, failure: code })
    .where(
      and(
        eq(customerExports.id, row.id),
        eq(customerExports.shopId, row.shopId),
        eq(customerExports.status, "pending"),
      ),
    )
    .returning({ id: customerExports.id });
  return updated.length === 1;
}

/** Ready exports whose file is older than `before` (oldest first; `customer_exports_sweep_idx`). */
export async function exportsToSweep(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<Array<{ id: string; shopId: string; fileKey: string }>> {
  const rows = await poolFor(scope)
    .select({
      id: customerExports.id,
      shopId: customerExports.shopId,
      fileKey: customerExports.fileKey,
    })
    .from(customerExports)
    .where(and(isNotNull(customerExports.fileKey), lt(customerExports.finishedAt, before)))
    .orderBy(customerExports.finishedAt)
    .limit(limit);
  return rows.flatMap((r) =>
    r.fileKey ? [{ id: r.id, shopId: r.shopId, fileKey: r.fileKey }] : [],
  );
}

/** The file is gone from the bucket: drop its key (the row stays as the record of the export). */
export async function markExportSwept(scope: SystemScope, id: string): Promise<boolean> {
  const updated = await poolFor(scope)
    .update(customerExports)
    .set({ fileKey: null, sweptAt: sql`now()` })
    .where(and(eq(customerExports.id, id), isNotNull(customerExports.fileKey)))
    .returning({ id: customerExports.id });
  return updated.length === 1;
}

/** Pending exports requested before `before`: the job died or never ran. Failed so the shop can export again. */
export async function failStaleExports(scope: SystemScope, before: Date): Promise<number> {
  const updated = await poolFor(scope)
    .update(customerExports)
    .set({ status: "failed", finishedAt: sql`now()`, failure: "timed_out" })
    .where(and(eq(customerExports.status, "pending"), lt(customerExports.requestedAt, before)))
    .returning({ id: customerExports.id });
  return updated.length;
}
