import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { users } from "@/server/db/schema/auth";
import { adminMembers, customerProfiles, memberships, shops } from "@/server/db/schema/core";
import { accountBlocks, accountRecoveries, dataRequests } from "@/server/db/schema/customer-admin";
import { withScope } from "./_base";
import { notReviewUser } from "./review-wall";

/*
 * Admin customer tools (P2-13; plan docs/phases/P2-13-plan.md). Every write goes through a SECURITY DEFINER that
 * re-checks the admin role itself (0071); reads are the admin's own RLS-scoped queries, audited by the service.
 */

/** `team`: the account holds a team row at some shop (P4-09, checked by the definer under the invite lock). */
export type BlockOutcome = "blocked" | "missing" | "erased" | "admin" | "team" | "already";
export type UnblockOutcome = "unblocked" | "missing" | "erased" | "not_blocked";

/** Blocks a customer account and deletes its sessions (definer `admin_block_user`, one transaction). */
export async function blockUser(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; userId: string; reason: string },
): Promise<BlockOutcome> {
  // admin-scope: the definer acts on this one account only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: BlockOutcome }>(
        sql`SELECT public.admin_block_user(${v.id}::uuid, ${v.userId}::uuid, ${v.reason}) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "missing";
}

/** Ends a customer account's open block (definer `admin_unblock_user`). */
export async function unblockUser(
  scope: AdminScope,
  tx: Transaction,
  v: { userId: string; reason: string },
): Promise<UnblockOutcome> {
  // admin-scope: the definer acts on this one account only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: UnblockOutcome }>(
        sql`SELECT public.admin_unblock_user(${v.userId}::uuid, ${v.reason}) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "missing";
}

export type AdminCustomerCursor = { name: string; id: string };

/** What the search matched on, already normalised by the service (never logged). */
export type AdminCustomerMatch =
  | { kind: "email"; email: string }
  | { kind: "phone"; phoneHash: string }
  | { kind: "member"; memberId: string; nameTerm: string | null }
  /** `nameTerm` is the name as typed: the query folds it, then escapes it. */
  | { kind: "name"; nameTerm: string }
  | { kind: "none" };

/**
 * The lookup's filters (plan §2). Inactive = flagged by the retention job after 24 months without a sign-in; an open
 * data request = an export or deletion still pending; an open recovery = opened or approved, not yet finished.
 */
export type AdminCustomerFilters = {
  blocked?: boolean;
  erased?: boolean;
  inactive?: boolean;
  openRequest?: boolean;
  openRecovery?: boolean;
};

/** True when at least one filter is on (an empty search box then still lists accounts). */
export const hasCustomerFilter = (f: AdminCustomerFilters): boolean =>
  Boolean(f.blocked || f.erased || f.inactive || f.openRequest || f.openRecovery);

export type AdminCustomerListItem = {
  userId: string;
  name: string;
  email: string | null;
  memberId: string | null;
  blocked: boolean;
  erased: boolean;
  createdAt: Date;
};

/** The name a list sorts and pages by: the customer profile's, or the account's when there is no profile yet. */
const sortName = sql<string>`coalesce(${customerProfiles.fullName}, ${users.name})`;

/**
 * `name` contains the term, whatever its accents, case or width (`public.moz_fold`, migration 0138). The raw term is
 * folded first and escaped after: folding turns ％ ＿ ＼ into LIKE's own characters. A term that folds to nothing
 * (accents only) matches nobody.
 */
const nameContains = (name: SQLWrapper, term: string): SQL =>
  sql`public.moz_fold(${name}) LIKE '%' || replace(replace(replace(nullif(btrim(public.moz_fold(${term}::text)), ''), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'`;

/**
 * The account's profile name contains the term. This reads every profile (EXPLAIN as moz_app, 31 Dec 2026): LIKE and
 * moz_fold aren't leakproof, so no trigram index can serve them under RLS (as in listing-reads.ts).
 */
const profileNamed = (term: string): SQL =>
  sql`${users.id} IN (SELECT ${customerProfiles.userId} FROM ${customerProfiles} WHERE ${nameContains(customerProfiles.fullName, term)})`;

/**
 * One page of customer accounts for the admin lookup (plan §2). Admin accounts are left out (the Team page owns
 * them), and the two review users (W7). An erased account shows "Former member" and no email or member ID.
 */
export async function searchAdminCustomers(
  scope: AdminScope,
  tx: Transaction,
  q: {
    match: AdminCustomerMatch;
    filters: AdminCustomerFilters;
    after: AdminCustomerCursor | null;
    limit: number;
  },
): Promise<AdminCustomerListItem[]> {
  // admin-scope: runs inside the caller's audited transaction (the transaction is passed in)
  const m = q.match;
  const matchSql: SQL | undefined =
    m.kind === "email"
      ? sql`lower(${users.email}) = ${m.email}`
      : m.kind === "phone"
        ? eq(customerProfiles.phoneHash, m.phoneHash)
        : m.kind === "member"
          ? or(
              eq(customerProfiles.memberId, m.memberId as never),
              m.nameTerm ? profileNamed(m.nameTerm) : undefined,
            )
          : m.kind === "name"
            ? or(
                profileNamed(m.nameTerm),
                and(isNull(customerProfiles.userId), nameContains(users.name, m.nameTerm)),
              )
            : undefined;
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          userId: users.id,
          name: sortName,
          email: users.email,
          memberId: customerProfiles.memberId,
          blockedAt: users.blockedAt,
          erasedAt: users.erasedAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(
          and(
            sql`NOT EXISTS (SELECT 1 FROM ${adminMembers} WHERE ${adminMembers.userId} = ${users.id})`,
            notReviewUser(users.id),
            matchSql,
            q.filters.blocked ? isNotNull(users.blockedAt) : undefined,
            q.filters.erased ? isNotNull(users.erasedAt) : undefined,
            q.filters.inactive ? isNotNull(users.inactiveFlaggedAt) : undefined,
            q.filters.openRequest
              ? sql`EXISTS (SELECT 1 FROM ${dataRequests} WHERE ${dataRequests.userId} = ${users.id} AND ${dataRequests.status} = 'pending')`
              : undefined,
            q.filters.openRecovery
              ? sql`EXISTS (SELECT 1 FROM ${accountRecoveries} WHERE ${accountRecoveries.userId} = ${users.id} AND ${accountRecoveries.status} IN ('open', 'approved'))`
              : undefined,
            q.after
              ? sql`(${sortName}, ${users.id}) > (${q.after.name}, ${q.after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(sortName), asc(users.id))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => {
    const erased = r.erasedAt !== null;
    return {
      userId: r.userId,
      name: erased ? "Former member" : r.name,
      email: erased ? null : r.email,
      memberId: erased || r.memberId === null ? null : String(r.memberId),
      blocked: r.blockedAt !== null,
      erased,
      createdAt: r.createdAt,
    };
  });
}

export type AdminCustomerAccount = {
  userId: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: Date;
  blockedAt: Date | null;
  erasedAt: Date | null;
  /** The latest sign-in (any method), kept by a trigger on `sessions` (0076). */
  lastSignInAt: Date | null;
  /** Set by the retention job after 24 months without a sign-in (plan §7). */
  inactiveFlaggedAt: Date | null;
  isAdmin: boolean;
  profile: {
    fullName: string;
    memberId: string;
    phone: { ciphertext: string; keyId: string } | null;
    birthdayMonth: number | null;
    createdAt: Date;
  } | null;
};

/** The account and its customer profile (the phone still sealed: the service masks it). */
export async function readAdminCustomerAccount(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<AdminCustomerAccount | null> {
  // admin-scope: runs inside the caller's audited adminRead, for the one account named
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          userId: users.id,
          name: users.name,
          email: users.email,
          emailVerified: users.emailVerified,
          createdAt: users.createdAt,
          blockedAt: users.blockedAt,
          erasedAt: users.erasedAt,
          lastSignInAt: users.lastSignInAt,
          inactiveFlaggedAt: users.inactiveFlaggedAt,
          isAdmin: sql<boolean>`EXISTS (SELECT 1 FROM ${adminMembers} WHERE ${adminMembers.userId} = ${users.id})`,
          fullName: customerProfiles.fullName,
          memberId: customerProfiles.memberId,
          phoneEnc: customerProfiles.phoneEnc,
          phoneKeyId: customerProfiles.phoneKeyId,
          birthdayMonth: customerProfiles.birthdayMonth,
          profileCreatedAt: customerProfiles.createdAt,
        })
        .from(users)
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(eq(users.id, userId))
        .limit(1),
    tx,
  );
  if (!row) return null;
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    createdAt: row.createdAt,
    blockedAt: row.blockedAt,
    erasedAt: row.erasedAt,
    lastSignInAt: row.lastSignInAt,
    inactiveFlaggedAt: row.inactiveFlaggedAt,
    isAdmin: row.isAdmin,
    profile:
      row.fullName === null || row.memberId === null || row.profileCreatedAt === null
        ? null
        : {
            fullName: row.fullName,
            memberId: String(row.memberId),
            phone:
              row.phoneEnc && row.phoneKeyId
                ? { ciphertext: row.phoneEnc, keyId: row.phoneKeyId }
                : null,
            birthdayMonth: row.birthdayMonth,
            createdAt: row.profileCreatedAt,
          },
  };
}

export type AdminCustomerMembership = {
  shopId: string;
  shopName: string;
  tier: string;
  progressGold: number;
  ingotsCompleted: number;
  joinedAt: Date;
  lastVisitAt: Date | null;
  leftAt: Date | null;
};

/** Every membership of the account, newest first, with the shop's name. */
export async function listAdminCustomerMemberships(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<AdminCustomerMembership[]> {
  // admin-scope: runs inside the caller's audited adminRead, for the one account named
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          shopId: memberships.shopId,
          shopName: shops.name,
          tier: memberships.tier,
          progressGold: memberships.progressGold,
          ingotsCompleted: memberships.ingotsCompleted,
          joinedAt: memberships.joinedAt,
          lastVisitAt: memberships.lastVisitAt,
          leftAt: memberships.leftAt,
        })
        .from(memberships)
        .innerJoin(shops, eq(shops.id, memberships.shopId))
        .where(eq(memberships.userId, userId))
        .orderBy(desc(memberships.joinedAt)),
    tx,
  );
  return rows;
}

export type AdminCustomerBlock = {
  blockedAt: Date;
  reason: string | null;
  unblockedAt: Date | null;
  unblockReason: string | null;
};

/** The account's blocks, newest first (the reasons are the admins' own words; erasure nulls them). */
export async function listAdminCustomerBlocks(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<AdminCustomerBlock[]> {
  // admin-scope: runs inside the caller's audited adminRead, for the one account named
  return withScope(
    scope,
    (db) =>
      db
        .select({
          blockedAt: accountBlocks.blockedAt,
          reason: accountBlocks.reason,
          unblockedAt: accountBlocks.unblockedAt,
          unblockReason: accountBlocks.unblockReason,
        })
        .from(accountBlocks)
        .where(eq(accountBlocks.userId, userId))
        .orderBy(desc(accountBlocks.blockedAt))
        .limit(20),
    tx,
  );
}

export type AdminCustomerAuditRow = { action: string; actorRole: string; at: Date };

/**
 * The last 20 audit rows about the account (action, who by role, when; never meta), through the meta-free definer
 * `admin_customer_audit` (P2-15 design check MEDIUM 1: full audit rows are the admin owner's only).
 */
export async function listAdminCustomerAudit(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<AdminCustomerAuditRow[]> {
  // admin-scope: runs inside the caller's audited adminRead, for the one account named
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ action: string; actor_role: string; at: Date | string }>(
        sql`SELECT * FROM public.admin_customer_audit(${userId}::uuid)`,
      ),
    tx,
  );
  return [...rows].map((r) => ({
    action: r.action,
    actorRole: r.actor_role,
    at: r.at instanceof Date ? r.at : new Date(r.at),
  }));
}

export type PendingDataRequestItem = {
  id: string;
  userId: string;
  kind: "export" | "deletion";
  source: "admin" | "self" | "retention";
  requestedAt: Date;
  dueAt: Date;
  /** Past its due date (the database's clock). */
  overdue: boolean;
  name: string;
  memberId: string | null;
};

/**
 * Pending export and deletion requests across every customer, by due date (the overdue ones come first, plan §8),
 * at most `limit`. The name is the profile's, or the account's when there is no profile yet.
 */
export async function listPendingDataRequests(
  scope: AdminScope,
  tx: Transaction,
  limit: number,
): Promise<PendingDataRequestItem[]> {
  // admin-scope: runs inside the caller's audited adminRead (the transaction is passed in)
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: dataRequests.id,
          userId: dataRequests.userId,
          kind: dataRequests.kind,
          source: dataRequests.source,
          requestedAt: dataRequests.requestedAt,
          dueAt: dataRequests.dueAt,
          overdue: sql<boolean>`${dataRequests.dueAt} < now()`,
          name: sortName,
          memberId: customerProfiles.memberId,
          erasedAt: users.erasedAt,
        })
        .from(dataRequests)
        .innerJoin(users, eq(users.id, dataRequests.userId))
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(eq(dataRequests.status, "pending"))
        .orderBy(asc(dataRequests.dueAt), asc(dataRequests.requestedAt), asc(dataRequests.id))
        .limit(limit),
    tx,
  );
  return rows.map((r) => {
    const erased = r.erasedAt !== null;
    return {
      id: r.id,
      userId: r.userId,
      kind: r.kind,
      source: r.source,
      requestedAt: r.requestedAt,
      dueAt: r.dueAt,
      overdue: r.overdue,
      name: erased ? "Former member" : r.name,
      memberId: erased || r.memberId === null ? null : String(r.memberId),
    };
  });
}
