import "server-only";
import { and, desc, eq, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { RECOVERY_HOLD_MS } from "@/lib/customer-admin";
import type { AdminScope, CustomerScope, PublicScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { type AccountRecovery, accountRecoveries, adminMembers, users } from "@/server/db/schema";
import { withScope } from "./_base";

/*
 * Account recoveries (P2-13 step D, plan §4; migration 0072). The web never writes the table: the definers
 * `account_recovery_open / _confirm / _approve / _cancel` decide and write in one statement each, the worker mints
 * the link tokens and runs `account_recovery_complete`. RLS lets an admin owner/support and the customer it is about
 * read the state columns (never the address, its key or a token hash).
 */

export type RecoveryOpenOutcome =
  | "opened"
  | "mismatch"
  | "erased"
  | "privileged"
  | "blocked"
  | "erasure_pending"
  | "same_email"
  | "email_taken"
  | "already_open";

export type RecoveryApproveOutcome =
  | "approved"
  | "missing"
  | "not_open"
  | "same_admin"
  | "unconfirmed"
  | "opener_gone"
  | "admin_too_new"
  | "invited"
  | "erased"
  | "privileged"
  | "blocked"
  | "erasure_pending"
  | "email_taken";

export type RecoveryCancelOutcome = "cancelled" | "invalid" | "finished";

/** Opens a request after the three proofs (definer `account_recovery_open`). */
// admin-scope: the definer re-checks the role and acts on the one account the proofs name
export async function openRecovery(
  scope: AdminScope,
  tx: Transaction,
  v: {
    id: string;
    memberId: string;
    phoneHash: string;
    shopId: string;
    newEmail: string;
    newEmailKey: string;
    newEmailMasked: string;
  },
): Promise<{ outcome: RecoveryOpenOutcome; userId: string | null }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: RecoveryOpenOutcome; user_id: string | null }>(
        sql`SELECT outcome, user_id FROM public.account_recovery_open(${v.id}::uuid, ${v.memberId},
              ${v.phoneHash}, ${v.shopId}::uuid, ${v.newEmail}, ${v.newEmailKey}, ${v.newEmailMasked})`,
      ),
    tx,
  );
  const row = [...rows][0];
  return { outcome: row?.outcome ?? "mismatch", userId: row?.user_id ?? null };
}

/** The second admin's approval (definer `account_recovery_approve`). */
// admin-scope: the definer re-checks the role and acts on the one request named
export async function approveRecovery(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<{ outcome: RecoveryApproveOutcome; userId: string | null; holdUntil: Date | null }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        outcome: RecoveryApproveOutcome;
        user_id: string | null;
        hold_until: string | null;
      }>(
        sql`SELECT outcome, user_id, hold_until FROM public.account_recovery_approve(${id}::uuid)`,
      ),
    tx,
  );
  const row = [...rows][0];
  return {
    outcome: row?.outcome ?? "missing",
    userId: row?.user_id ?? null,
    holdUntil: row?.hold_until ? new Date(row.hold_until) : null,
  };
}

/**
 * Cancels a live request (definer `account_recovery_cancel`): with `tokenHash` the old address's link (public
 * scope); without, the admin or the signed-in customer it is about.
 */
// admin-scope: the definer decides who may cancel the one request named
export async function cancelRecovery(
  scope: AdminScope | CustomerScope | PublicScope,
  tx: Transaction,
  id: string,
  tokenHash: string | null,
): Promise<{ outcome: RecoveryCancelOutcome; userId: string | null; source: string | null }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: RecoveryCancelOutcome; user_id: string | null; source: string | null }>(
        sql`SELECT outcome, user_id, source FROM public.account_recovery_cancel(${id}::uuid, ${tokenHash})`,
      ),
    tx,
  );
  const row = [...rows][0];
  return {
    outcome: row?.outcome ?? "invalid",
    userId: row?.user_id ?? null,
    source: row?.source ?? null,
  };
}

/** The new address's link (definer `account_recovery_confirm`): true when it confirmed the request. */
export async function confirmRecoveryEmail(
  scope: PublicScope,
  tx: Transaction,
  id: string,
  tokenHash: string,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: string }>(
        sql`SELECT public.account_recovery_confirm(${id}::uuid, ${tokenHash}) AS outcome`,
      ),
    tx,
  );
  return [...rows][0]?.outcome === "confirmed";
}

/** What the admin page and Me show about a request (no address, key or token hash). */
export type RecoveryView = Pick<
  AccountRecovery,
  | "id"
  | "userId"
  | "newEmailMasked"
  | "newEmailConfirmedAt"
  | "openedBy"
  | "openedAt"
  | "approvedBy"
  | "approvedAt"
  | "holdUntil"
  | "cancelledAt"
  | "cancelSource"
  | "completedAt"
  | "failure"
  | "status"
>;

const viewColumns = {
  id: accountRecoveries.id,
  userId: accountRecoveries.userId,
  newEmailMasked: accountRecoveries.newEmailMasked,
  newEmailConfirmedAt: accountRecoveries.newEmailConfirmedAt,
  openedBy: accountRecoveries.openedBy,
  openedAt: accountRecoveries.openedAt,
  approvedBy: accountRecoveries.approvedBy,
  approvedAt: accountRecoveries.approvedAt,
  holdUntil: accountRecoveries.holdUntil,
  cancelledAt: accountRecoveries.cancelledAt,
  cancelSource: accountRecoveries.cancelSource,
  completedAt: accountRecoveries.completedAt,
  failure: accountRecoveries.failure,
  status: accountRecoveries.status,
};

/** One account's requests, newest first (RLS: an admin owner/support, or the customer themselves). */
// admin-scope: RLS limits the rows to an admin owner/support or the customer's own
export async function listUserRecoveries(
  scope: AdminScope | CustomerScope,
  userId: string,
  limit = 20,
  tx?: Transaction,
): Promise<RecoveryView[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select(viewColumns)
        .from(accountRecoveries)
        .where(eq(accountRecoveries.userId, userId))
        .orderBy(desc(accountRecoveries.openedAt))
        .limit(limit),
    tx,
  );
}

// ── worker side (system scope, moz_worker) ─────────────────────────────────────────────────

/** The whole row, for the jobs (address and token hashes included). */
export async function readRecoveryForJob(
  scope: SystemScope,
  id: string,
): Promise<AccountRecovery | null> {
  const [row] = await withScope(scope, (q) =>
    q.select().from(accountRecoveries).where(eq(accountRecoveries.id, id)).limit(1),
  );
  return row ?? null;
}

/** The account's current login email, unless it was erased. */
export async function readLoginEmail(scope: SystemScope, userId: string): Promise<string | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.erasedAt)))
      .limit(1),
  );
  return row?.email ?? null;
}

/** Sets an open, unconfirmed request's confirm link (a new hash replaces an earlier one); false when it can't. */
export async function setConfirmTokenHash(
  scope: SystemScope,
  id: string,
  tokenHash: string,
  openedAfter: Date,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({ confirmTokenHash: tokenHash })
      .where(
        and(
          eq(accountRecoveries.id, id),
          eq(accountRecoveries.status, "open"),
          isNull(accountRecoveries.newEmailConfirmedAt),
          gt(accountRecoveries.openedAt, openedAfter),
        ),
      )
      .returning({ id: accountRecoveries.id }),
  );
  return rows.length > 0;
}

/** Sets an approved request's cancel link (a new hash replaces an earlier one); false when it isn't approved. */
export async function setCancelTokenHash(
  scope: SystemScope,
  id: string,
  tokenHash: string,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({ cancelTokenHash: tokenHash })
      .where(and(eq(accountRecoveries.id, id), eq(accountRecoveries.status, "approved")))
      .returning({ id: accountRecoveries.id }),
  );
  return rows.length > 0;
}

/**
 * Stamps the old-address notice as sent (the database's now()) on an approved request; false when it isn't approved.
 * Completion waits for this stamp and 72 h after it (0074).
 */
export async function markRecoveryNoticeSent(scope: SystemScope, id: string): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({ noticeSentAt: sql`now()` })
      .where(and(eq(accountRecoveries.id, id), eq(accountRecoveries.status, "approved")))
      .returning({ id: accountRecoveries.id }),
  );
  return rows.length > 0;
}

/**
 * Approved requests whose hold has ended, oldest first: 72 h after the approval and after the old-address notice
 * (a request whose notice never went is due, and fails as `notice_unsent`).
 */
export async function dueRecoveries(
  scope: SystemScope,
  now: Date,
  limit: number,
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: accountRecoveries.id })
      .from(accountRecoveries)
      .where(
        and(
          eq(accountRecoveries.status, "approved"),
          lte(accountRecoveries.holdUntil, now),
          or(
            isNull(accountRecoveries.noticeSentAt),
            lte(accountRecoveries.noticeSentAt, new Date(now.getTime() - RECOVERY_HOLD_MS)),
          ),
        ),
      )
      .orderBy(accountRecoveries.holdUntil)
      .limit(limit),
  );
  return rows.map((r) => r.id);
}

export type RecoveryCompletion =
  | { outcome: "completed"; userId: string; oldEmail: string; newEmail: string }
  | { outcome: "failed"; userId: string; failure: string }
  | { outcome: "skipped" };

/** Runs one request past its hold (definer `account_recovery_complete`, in the caller's transaction). */
export async function completeRecovery(
  scope: SystemScope,
  tx: Transaction,
  id: string,
): Promise<RecoveryCompletion> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        outcome: "completed" | "failed" | "skipped";
        failure: string | null;
        user_id: string | null;
        old_email: string | null;
        new_email: string | null;
      }>(
        sql`SELECT outcome, failure, user_id, old_email, new_email
              FROM public.account_recovery_complete(${id}::uuid)`,
      ),
    tx,
  );
  const row = [...rows][0];
  if (row?.outcome === "completed" && row.user_id && row.old_email && row.new_email)
    return {
      outcome: "completed",
      userId: row.user_id,
      oldEmail: row.old_email,
      newEmail: row.new_email,
    };
  if (row?.outcome === "failed" && row.user_id)
    return { outcome: "failed", userId: row.user_id, failure: row.failure ?? "unknown" };
  return { outcome: "skipped" };
}

/**
 * Cancels open requests whose new address wasn't confirmed within its link's life (source `system`); returns
 * their ids. A confirmed open request waits for the second admin (they may still cancel it).
 */
export async function expireUnconfirmedRecoveries(
  scope: SystemScope,
  openedBefore: Date,
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({
        status: "cancelled",
        cancelledAt: sql`now()`,
        cancelSource: "system",
        newEmail: null,
        confirmTokenHash: null,
      })
      .where(
        and(
          eq(accountRecoveries.status, "open"),
          isNull(accountRecoveries.newEmailConfirmedAt),
          lt(accountRecoveries.openedAt, openedBefore),
        ),
      )
      .returning({ id: accountRecoveries.id }),
  );
  return rows.map((r) => r.id);
}

/** Forgets a completed request's old address (its notice went out, or 7 days passed); false when none was kept. */
export async function clearOldEmail(scope: SystemScope, id: string): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({ oldEmail: null })
      .where(and(eq(accountRecoveries.id, id), isNotNull(accountRecoveries.oldEmail)))
      .returning({ id: accountRecoveries.id }),
  );
  return rows.length > 0;
}

/** Forgets every old address still kept on a request completed before `before`; returns how many. */
export async function clearStaleOldEmails(scope: SystemScope, before: Date): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q
      .update(accountRecoveries)
      .set({ oldEmail: null })
      .where(
        and(
          isNotNull(accountRecoveries.oldEmail),
          eq(accountRecoveries.status, "completed"),
          lt(accountRecoveries.completedAt, before),
        ),
      )
      .returning({ id: accountRecoveries.id }),
  );
  return rows.length;
}

/** Active admin owners (the recovery alerts' recipients). */
export async function activeAdminOwners(scope: SystemScope): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ userId: adminMembers.userId })
      .from(adminMembers)
      .where(and(eq(adminMembers.role, "owner"), eq(adminMembers.active, true)))
      .limit(100),
  );
  return rows.map((r) => r.userId);
}
