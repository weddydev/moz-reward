import "server-only";
import { and, asc, desc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import type { ComplaintAbout, ComplaintStatus } from "@/lib/complaints";
import type { AdminScope, CustomerScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { users } from "@/server/db/schema/auth";
import { customerProfiles } from "@/server/db/schema/core";
import { dataComplaints } from "@/server/db/schema/data-complaints";
import { withScope } from "./_base";

/**
 * Data protection complaints (C-314; migration 0140). The customer's own rows by RLS; the admin's reads run inside
 * the caller's audited `adminRead`; the list never selects the text (design check [23]), only the detail does.
 */

export type OwnComplaint = {
  id: string;
  about: ComplaintAbout;
  status: ComplaintStatus;
  createdAt: Date;
  ackDueAt: Date;
};

export async function insertOwnComplaint(
  scope: CustomerScope,
  tx: Transaction,
  row: { id: string; about: ComplaintAbout; details: string },
): Promise<{ id: string; createdAt: Date; ackDueAt: Date }> {
  // Raw SQL naming only the granted columns (KI-78: Drizzle names every column, the grant is column-level [21]).
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ id: string; created_at: string | Date; ack_due_at: string | Date }>(
        sql`INSERT INTO public.data_complaints (id, user_id, about, details)
            VALUES (${row.id}, ${scope.userId}, ${row.about}, ${row.details})
            RETURNING id, created_at, ack_due_at`,
      ),
    tx,
  );
  const first = [...rows][0];
  const made = first && {
    id: first.id,
    createdAt: new Date(first.created_at),
    ackDueAt: new Date(first.ack_due_at),
  };
  if (!made) throw new Error("complaint insert returned nothing");
  return made;
}

/** Open or acknowledged complaints of the signed-in customer (the guard allows 5). */
export async function countOwnUnresolved(scope: CustomerScope): Promise<number> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(dataComplaints)
      .where(and(eq(dataComplaints.userId, scope.userId), ne(dataComplaints.status, "closed"))),
  );
  return row?.n ?? 0;
}

/** The customer's own complaints, newest first (no text: the list says what and when). */
export async function listOwnComplaintRows(scope: CustomerScope): Promise<OwnComplaint[]> {
  return withScope(scope, (db) =>
    db
      .select({
        id: dataComplaints.id,
        about: dataComplaints.about,
        status: dataComplaints.status,
        createdAt: dataComplaints.createdAt,
        ackDueAt: dataComplaints.ackDueAt,
      })
      .from(dataComplaints)
      .where(eq(dataComplaints.userId, scope.userId))
      .orderBy(desc(dataComplaints.createdAt), desc(dataComplaints.id))
      .limit(50),
  );
}

export type UnresolvedComplaintItem = {
  id: string;
  userId: string;
  about: ComplaintAbout;
  status: ComplaintStatus;
  createdAt: Date;
  ackDueAt: Date;
  overdue: boolean;
  name: string | null;
  memberId: string | null;
  erasedAt: Date | null;
};

/** The admin queue's complaints still open or acknowledged, earliest due first. Never the text [23]. */
export async function listUnresolvedComplaints(
  scope: AdminScope,
  tx: Transaction,
  limit: number,
): Promise<UnresolvedComplaintItem[]> {
  // admin-scope: runs inside the caller's audited adminRead (the transaction is passed in)
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: dataComplaints.id,
          userId: dataComplaints.userId,
          about: dataComplaints.about,
          status: dataComplaints.status,
          createdAt: dataComplaints.createdAt,
          ackDueAt: dataComplaints.ackDueAt,
          overdue: sql<boolean>`${dataComplaints.status} = 'open' AND ${dataComplaints.ackDueAt} < now()`,
          name: sql<string | null>`coalesce(${customerProfiles.fullName}, ${users.name})`,
          memberId: customerProfiles.memberId,
          erasedAt: users.erasedAt,
        })
        .from(dataComplaints)
        .innerJoin(users, eq(users.id, dataComplaints.userId))
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(ne(dataComplaints.status, "closed"))
        .orderBy(
          sql`${dataComplaints.status} = 'acknowledged'`,
          asc(dataComplaints.ackDueAt),
          asc(dataComplaints.id),
        )
        .limit(limit),
    tx,
  );
}

export type ComplaintDetail = UnresolvedComplaintItem & {
  details: string | null;
  detailsErasedAt: Date | null;
  acknowledgedAt: Date | null;
  closedAt: Date | null;
  email: string | null;
};

/** One complaint with its text and who made it (member ID, name, email; never the phone [27]). */
export async function readComplaintRow(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<ComplaintDetail | null> {
  // admin-scope: runs inside the caller's audited adminRead (the transaction is passed in)
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: dataComplaints.id,
          userId: dataComplaints.userId,
          about: dataComplaints.about,
          status: dataComplaints.status,
          createdAt: dataComplaints.createdAt,
          ackDueAt: dataComplaints.ackDueAt,
          overdue: sql<boolean>`${dataComplaints.status} = 'open' AND ${dataComplaints.ackDueAt} < now()`,
          name: sql<string | null>`coalesce(${customerProfiles.fullName}, ${users.name})`,
          memberId: customerProfiles.memberId,
          erasedAt: users.erasedAt,
          details: dataComplaints.details,
          detailsErasedAt: dataComplaints.detailsErasedAt,
          acknowledgedAt: dataComplaints.acknowledgedAt,
          closedAt: dataComplaints.closedAt,
          email: users.email,
        })
        .from(dataComplaints)
        .innerJoin(users, eq(users.id, dataComplaints.userId))
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(eq(dataComplaints.id, id))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * Moves a complaint forward (the guard stamps who and when, and refuses a step back or the admin's own complaint).
 * Null when no row moved: missing, invisible, or already at or past `to`.
 */
export async function progressComplaintRow(
  scope: AdminScope,
  tx: Transaction,
  id: string,
  to: "acknowledged" | "closed",
): Promise<{ id: string } | null> {
  // admin-scope: the RLS policy and the guard re-check the role and refuse the admin's own complaint
  const from: ComplaintStatus[] = to === "acknowledged" ? ["open"] : ["open", "acknowledged"];
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(dataComplaints)
        .set({ status: to })
        .where(and(eq(dataComplaints.id, id), inArray(dataComplaints.status, from)))
        .returning({ id: dataComplaints.id }),
    tx,
  );
  return row ?? null;
}

/** Open complaints whose acknowledgement is due by `before` (the daily alert sweep), earliest first. */
export async function openComplaintsDueBy(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<Array<{ id: string; ackDueAt: Date }>> {
  return withScope(scope, (db) =>
    db
      .select({ id: dataComplaints.id, ackDueAt: dataComplaints.ackDueAt })
      .from(dataComplaints)
      .where(and(eq(dataComplaints.status, "open"), lte(dataComplaints.ackDueAt, before)))
      .orderBy(asc(dataComplaints.ackDueAt), asc(dataComplaints.id))
      .limit(limit),
  );
}
