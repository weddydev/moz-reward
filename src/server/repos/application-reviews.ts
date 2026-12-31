import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import type { ApplicationPayload } from "@/lib/registration-fields";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  adminMembers,
  applicationNotes,
  applications,
  type PlanType,
  plans,
  shops,
  users,
} from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * The admin side of shop applications (P2-09): the inbox, one application, its notes, the reject/approve decision
 * and the shop an approval created. The public side (`/join` inserts, the confirmation mail) is `applications.ts`.
 * Migration 0053 holds the walls. Every function runs in the caller's transaction (`tx`); the services decide,
 * audit and write the outbox there.
 */

export type ApplicationStatus = "pending" | "approved" | "rejected";

export type ApplicationListItem = {
  id: string;
  businessName: string;
  email: string;
  plan: PlanType;
  status: ApplicationStatus;
  town: string | null;
  createdAt: Date;
  /** `created_at::text`, microseconds kept: the keyset cursor (a JS Date would drop them and skip rows). */
  cursorAt: string;
};

/** The last row's `created_at` exactly as Postgres printed it, and its id. */
export type ApplicationCursor = { at: string; id: string };

/**
 * One page of applications, newest first (keyset on created_at, id).
 * admin-scope: the admin applications inbox, read inside the caller's audited adminRead transaction.
 */
export async function listApplications(
  scope: AdminScope,
  tx: Transaction,
  q: { status: ApplicationStatus; after: ApplicationCursor | null; limit: number },
): Promise<ApplicationListItem[]> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: applications.id,
          businessName: applications.businessName,
          email: applications.email,
          plan: applications.plan,
          status: applications.status,
          town: sql<string | null>`${applications.payload}->>'town'`,
          createdAt: applications.createdAt,
          cursorAt: sql<string>`${applications.createdAt}::text`,
        })
        .from(applications)
        .where(
          and(
            eq(applications.status, q.status),
            q.after
              ? sql`(${applications.createdAt}, ${applications.id}) < (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(applications.createdAt), desc(applications.id))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => ({ ...r, status: r.status as ApplicationStatus }));
}

/** Counts per status for the inbox tabs. admin-scope: the inbox's own tab counts, in the audited read. */
export async function countApplications(
  scope: AdminScope,
  tx: Transaction,
): Promise<Record<ApplicationStatus, number>> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({ status: applications.status, n: sql<number>`count(*)::int` })
        .from(applications)
        .groupBy(applications.status),
    tx,
  );
  const out: Record<ApplicationStatus, number> = { pending: 0, approved: 0, rejected: 0 };
  for (const r of rows) out[r.status as ApplicationStatus] = r.n;
  return out;
}

export type ApplicationDetail = {
  id: string;
  /** DI-01: the shop's country (the column the approval copies). */
  country: CountryCode;
  email: string;
  businessName: string;
  plan: PlanType;
  payload: ApplicationPayload;
  status: ApplicationStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  shopId: string | null;
  /** The Shop Terms version agreed to on /join (C-132); null before versions were recorded. */
  termsVersion: string | null;
  createdAt: Date;
};

/** One application. admin-scope: the detail view, inside the caller's audited adminRead (M6). */
export async function readApplication(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<ApplicationDetail | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: applications.id,
          country: applications.country,
          email: applications.email,
          businessName: applications.businessName,
          plan: applications.plan,
          payload: applications.payload,
          status: applications.status,
          reviewedBy: applications.reviewedBy,
          reviewedAt: applications.reviewedAt,
          rejectionReason: applications.rejectionReason,
          shopId: applications.shopId,
          termsVersion: applications.termsVersion,
          createdAt: applications.createdAt,
        })
        .from(applications)
        .where(eq(applications.id, id))
        .limit(1),
    tx,
  );
  return row ? { ...row, status: row.status as ApplicationStatus } : null;
}

export type ApplicationNote = {
  id: string;
  authorName: string | null;
  body: string;
  createdAt: Date;
};

/** An application's notes, oldest first. admin-scope: notes of the application being viewed (audited read). */
export async function listApplicationNotes(
  scope: AdminScope,
  tx: Transaction,
  applicationId: string,
): Promise<ApplicationNote[]> {
  return withScope(
    scope,
    (db) =>
      db
        .select({
          id: applicationNotes.id,
          authorName: users.name,
          body: applicationNotes.body,
          createdAt: applicationNotes.createdAt,
        })
        .from(applicationNotes)
        .leftJoin(users, eq(users.id, applicationNotes.authorId))
        .where(eq(applicationNotes.applicationId, applicationId))
        .orderBy(asc(applicationNotes.createdAt), asc(applicationNotes.id)),
    tx,
  );
}

/** admin-scope: an audited admin write of one note, as the caller (RLS author_id = app_user_id()). */
export async function insertApplicationNote(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; applicationId: string; body: string },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.execute(sql`
        INSERT INTO application_notes (id, application_id, author_id, body)
        VALUES (${v.id}, ${v.applicationId}, ${scope.userId}, ${v.body})`),
    tx,
  );
}

/**
 * Rejects a pending application (one statement; RLS: owner/support, as the caller, now()). Null = not pending
 * (already decided) or not allowed. admin-scope: an audited decision on one application.
 */
export async function rejectPendingApplication(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; reason: string },
): Promise<{ id: string } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(applications)
        .set({
          status: "rejected",
          rejectionReason: v.reason,
          reviewedBy: scope.userId,
          reviewedAt: sql`now()`,
        })
        .where(and(eq(applications.id, v.id), eq(applications.status, "pending")))
        .returning({ id: applications.id }),
    tx,
  );
  return row ?? null;
}

/**
 * Step 1 of an activation: approves a pending application and names its new shop, in one statement under the
 * row lock (M1). Null = already handled (a second or concurrent activation, or a rejected one).
 * admin-scope: an audited decision on one application.
 */
export async function approvePendingApplication(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; shopId: string },
): Promise<{ email: string; country: CountryCode; payload: ApplicationPayload } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(applications)
        .set({
          status: "approved",
          shopId: v.shopId,
          reviewedBy: scope.userId,
          reviewedAt: sql`now()`,
        })
        .where(and(eq(applications.id, v.id), eq(applications.status, "pending")))
        .returning({
          email: applications.email,
          // DI-01: the column (CHECK-constrained) is the country's one source, never the payload (M2).
          country: applications.country,
          payload: applications.payload,
        }),
    tx,
  );
  return row ?? null;
}

/** Whether an email belongs to an admin member (M5: such an applicant is refused). admin-scope: one email check. */
export async function emailIsAdmin(
  scope: AdminScope,
  tx: Transaction,
  email: string,
): Promise<boolean> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({ id: adminMembers.userId })
        .from(adminMembers)
        .innerJoin(users, eq(users.id, adminMembers.userId))
        .where(eq(users.email, email))
        .limit(1),
    tx,
  );
  return Boolean(row);
}

export type ActivatedShop = {
  id: string;
  shopCode: string;
  name: string;
  status: string;
  /** Null when the reader can't see plans (support: RLS `plans_admin_read` is owner/finance). */
  planType: PlanType | null;
  startsOn: string | null;
  expiresOn: string | null;
};

/**
 * The shop an approved application became, for the decided application's outcome card.
 * admin-scope: the one shop named by the application being viewed, inside the caller's audited adminRead (M6).
 */
export async function readActivatedShop(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<ActivatedShop | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: shops.id,
          shopCode: shops.shopCode,
          name: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          status: shops.status,
          planType: plans.type,
          startsOn: plans.startsOn,
          expiresOn: plans.expiresOn,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
        .where(eq(shops.id, shopId as ShopId))
        .limit(1),
    tx,
  );
  return row ?? null;
}
