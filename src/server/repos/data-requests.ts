import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { AdminScope, CustomerScope, PublicScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { adminMembers, type DataRequest, dataRequests, users } from "@/server/db/schema";
import { withScope } from "./_base";

/*
 * Data requests (P2-13 step C, plan §5; migration 0072). The web opens a pending request (admin owner/support for a
 * customer, or a customer for themselves) and reads them; RLS says who, and the guard sets the due date and keeps
 * every status column for the worker.
 */

export type DataRequestKind = DataRequest["kind"];

/** What the admin pages and Me show about one request (no file key, no token hash). */
export type DataRequestView = Pick<
  DataRequest,
  | "id"
  | "userId"
  | "kind"
  | "source"
  | "requestedAt"
  | "dueAt"
  | "status"
  | "finishedAt"
  | "linkExpiresAt"
  | "downloadCount"
  | "sweptAt"
  | "failure"
>;

const viewColumns = {
  id: dataRequests.id,
  userId: dataRequests.userId,
  kind: dataRequests.kind,
  source: dataRequests.source,
  requestedAt: dataRequests.requestedAt,
  dueAt: dataRequests.dueAt,
  status: dataRequests.status,
  finishedAt: dataRequests.finishedAt,
  linkExpiresAt: dataRequests.linkExpiresAt,
  downloadCount: dataRequests.downloadCount,
  sweptAt: dataRequests.sweptAt,
  failure: dataRequests.failure,
};

type Requester = AdminScope | CustomerScope;

/**
 * Inserts a pending request in the caller's name (`requested_by` = the scope's user, as RLS demands). The partial
 * unique index refuses a second open request of the same kind (23505): the service then returns the first.
 */
// admin-scope: one INSERT in the caller's own name; RLS limits it to an admin owner/support or the customer
export async function insertDataRequest(
  scope: Requester,
  tx: Transaction,
  row: { id: string; userId: string; kind: DataRequestKind },
): Promise<DataRequestView> {
  const [inserted] = await withScope(
    scope,
    (db) =>
      db
        .insert(dataRequests)
        .values({
          id: row.id,
          userId: row.userId,
          kind: row.kind,
          source: scope.kind === "admin" ? "admin" : "self",
          requestedBy: scope.userId,
          // The guard compares these with now(): the database's clock, not the app's.
          requestedAt: sql`now()`,
          createdAt: sql`now()`,
          updatedAt: sql`now()`,
          // Placeholder: the guard always replaces it with requested_at + 1 calendar month, at most 30 days.
          dueAt: sql`now()`,
        })
        .returning(viewColumns),
    tx,
  );
  if (!inserted) throw new Error("data request insert returned no row");
  return inserted;
}

/** The user's open (pending) request of this kind, if any. */
// admin-scope: one customer's own requests (RLS), or an admin owner/support's read inside an audited action
export async function readOpenDataRequest(
  scope: Requester,
  userId: string,
  kind: DataRequestKind,
  tx?: Transaction,
): Promise<DataRequestView | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select(viewColumns)
        .from(dataRequests)
        .where(
          and(
            eq(dataRequests.userId, userId),
            eq(dataRequests.kind, kind),
            eq(dataRequests.status, "pending"),
          ),
        )
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** How many requests of this kind the customer made themselves since `since` (the self-service limit). */
export async function countOwnRequestsSince(
  scope: CustomerScope,
  kind: DataRequestKind,
  since: Date,
): Promise<number> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.userId, scope.userId),
          eq(dataRequests.kind, kind),
          eq(dataRequests.source, "self"),
          gte(dataRequests.requestedAt, since),
        ),
      ),
  );
  return row?.n ?? 0;
}

/** Every request about one user, newest first (at most `limit`). */
// admin-scope: one customer's own requests (RLS), or an admin owner/support's read inside an audited adminRead
export async function listUserDataRequests(
  scope: Requester,
  userId: string,
  limit: number,
  tx?: Transaction,
): Promise<DataRequestView[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select(viewColumns)
        .from(dataRequests)
        .where(eq(dataRequests.userId, userId))
        .orderBy(desc(dataRequests.requestedAt), desc(dataRequests.id))
        .limit(limit),
    tx,
  );
}

// ── worker side (system scope, moz_worker) ─────────────────────────────────────────────────

/** The whole row, for the job (file key and link hash included). */
export async function readDataRequestForJob(
  scope: SystemScope,
  id: string,
): Promise<DataRequest | null> {
  const [row] = await withScope(scope, (db) =>
    db.select().from(dataRequests).where(eq(dataRequests.id, id)).limit(1),
  );
  return row ?? null;
}

/**
 * Whether the user is still an active admin in one of `roles` (default owner or support: the requester of an admin
 * request; the erasure job asks for owner only).
 */
export async function isActiveCustomerAdmin(
  scope: SystemScope,
  userId: string,
  roles: readonly ("owner" | "support")[] = ["owner", "support"],
): Promise<boolean> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({ userId: adminMembers.userId })
      .from(adminMembers)
      .where(
        and(
          eq(adminMembers.userId, userId),
          eq(adminMembers.active, true),
          inArray(adminMembers.role, [...roles]),
        ),
      )
      .limit(1),
  );
  return row !== undefined;
}

/** The account's address and state, for the job and the mail. */
export async function readAccountState(
  scope: SystemScope,
  userId: string,
): Promise<{ email: string; erasedAt: Date | null } | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({ email: users.email, erasedAt: users.erasedAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
  );
  return row ?? null;
}

const pending = (id: string) => and(eq(dataRequests.id, id), eq(dataRequests.status, "pending"));

/** pending → ready with its file (compare-and-set); the finish time, or null when it was no longer pending. */
export async function finishDsarExport(
  scope: SystemScope,
  tx: Transaction,
  id: string,
  fileKey: string,
): Promise<Date | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(dataRequests)
        .set({ status: "ready", finishedAt: sql`now()`, fileKey })
        .where(pending(id))
        .returning({ finishedAt: dataRequests.finishedAt }),
    tx,
  );
  return row?.finishedAt ?? null;
}

/** pending → failed (or cancelled) with a short code; false when it was no longer pending. */
export async function endDataRequest(
  scope: SystemScope,
  id: string,
  outcome: { status: "failed"; failure: string } | { status: "cancelled" },
  tx?: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .update(dataRequests)
        .set({
          status: outcome.status,
          finishedAt: sql`now()`,
          failure: outcome.status === "failed" ? outcome.failure : null,
        })
        .where(pending(id))
        .returning({ id: dataRequests.id }),
    tx,
  );
  return rows.length > 0;
}

/**
 * Sets a ready export's emailed link (a new token hash replaces any earlier one; the link ends with the file, 7
 * days after it was ready). False when the export isn't ready or its file is gone.
 */
export async function setDsarLink(
  scope: SystemScope,
  id: string,
  link: { tokenHash: string; expiresAt: Date },
): Promise<boolean> {
  const rows = await withScope(scope, (db) =>
    db
      .update(dataRequests)
      .set({ linkTokenHash: link.tokenHash, linkExpiresAt: link.expiresAt })
      .where(
        and(
          eq(dataRequests.id, id),
          eq(dataRequests.kind, "export"),
          eq(dataRequests.status, "ready"),
          isNotNull(dataRequests.fileKey),
        ),
      )
      .returning({ id: dataRequests.id }),
  );
  return rows.length > 0;
}

export type DsarSweepRow = Pick<DataRequest, "id" | "userId" | "fileKey">;

/** Ready exports still holding a file that became ready before `before` (oldest first). */
export async function dsarFilesToSweep(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<DsarSweepRow[]> {
  return withScope(scope, (db) =>
    db
      .select({ id: dataRequests.id, userId: dataRequests.userId, fileKey: dataRequests.fileKey })
      .from(dataRequests)
      .where(and(isNotNull(dataRequests.fileKey), lt(dataRequests.finishedAt, before)))
      .orderBy(asc(dataRequests.finishedAt), asc(dataRequests.id))
      .limit(limit),
  );
}

/** A user's ready exports still holding a file (erasure removes them, plan §5 [11]). */
export async function dsarFilesOfUser(
  scope: SystemScope,
  userId: string,
  tx?: Transaction,
): Promise<DsarSweepRow[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({ id: dataRequests.id, userId: dataRequests.userId, fileKey: dataRequests.fileKey })
        .from(dataRequests)
        .where(and(eq(dataRequests.userId, userId), isNotNull(dataRequests.fileKey))),
    tx,
  );
}

/** The file is gone: clears the key and the link, stamps `swept_at`. */
export async function markDsarSwept(scope: SystemScope, id: string): Promise<boolean> {
  const rows = await withScope(scope, (db) =>
    db
      .update(dataRequests)
      .set({ fileKey: null, sweptAt: sql`now()`, linkTokenHash: null, linkExpiresAt: null })
      .where(and(eq(dataRequests.id, id), isNotNull(dataRequests.fileKey)))
      .returning({ id: dataRequests.id }),
  );
  return rows.length > 0;
}

/** Pending exports requested before `before` (their job died): failed `timed_out`; returns their ids. */
export async function failStaleDsarExports(scope: SystemScope, before: Date): Promise<string[]> {
  const rows = await withScope(scope, (db) =>
    db
      .update(dataRequests)
      .set({ status: "failed", finishedAt: sql`now()`, failure: "timed_out" })
      .where(
        and(
          eq(dataRequests.kind, "export"),
          eq(dataRequests.status, "pending"),
          lt(dataRequests.requestedAt, before),
        ),
      )
      .returning({ id: dataRequests.id }),
  );
  return rows.map((r) => r.id);
}

/** One download of a ready export through the definer (0072): the file key and owner, or null. */
export async function takeDsarDownload(
  scope: CustomerScope | PublicScope,
  requestId: string,
  tokenHash: string | null,
  tx?: Transaction,
): Promise<{ userId: string; fileKey: string; downloads: number } | null> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string; file_key: string; downloads: number }>(
        sql`SELECT user_id, file_key, downloads FROM public.dsar_take_download(${requestId}::uuid, ${tokenHash})`,
      ),
    tx,
  );
  const row = [...rows][0];
  return row ? { userId: row.user_id, fileKey: row.file_key, downloads: row.downloads } : null;
}
