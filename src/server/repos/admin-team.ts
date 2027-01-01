import "server-only";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { AdminInviteKind, AdminTeamRole } from "@/lib/admin-team";
import type { AdminScope, AuthScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { adminInvites, adminMembers, passkeys, twoFactors, users } from "@/server/db/schema";
import { poolFor, withScope } from "./_base";

/**
 * Admin team (P2-15; plan docs/phases/P2-15-plan.md §2; migration 0086). The owner's side runs in the admin scope:
 * RLS lets only an active admin owner read and write `admin_invites` (guard: a web insert is a 72 h `join` invite,
 * never for an active admin) and change `role` / `active` of an active `admin_members` row; the member list comes from
 * `admin_team()`, the reset from `admin_reset_second_factor` (its own definer role). The invitee's side calls the
 * moz_admin_team definers as moz_auth.
 */

export type AdminMember = {
  userId: string;
  name: string;
  email: string;
  role: AdminTeamRole;
  active: boolean;
  totp: boolean;
  passkeys: number;
  addedAt: Date;
  invitedByName: string | null;
  /** P5-07 (plan row 7): the sealed break-glass owner (shown, never managed from the web). */
  breakGlass: boolean;
};

export type AdminInviteRecord = {
  id: string;
  email: string;
  role: AdminTeamRole;
  kind: AdminInviteKind;
  targetUserId: string | null;
  invitedBy: string | null;
  expiresAt: Date;
  sendCount: number;
  createdAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
};

const INVITE = {
  id: adminInvites.id,
  email: adminInvites.email,
  role: adminInvites.role,
  kind: adminInvites.kind,
  targetUserId: adminInvites.targetUserId,
  invitedBy: adminInvites.invitedBy,
  expiresAt: adminInvites.expiresAt,
  sendCount: adminInvites.sendCount,
  createdAt: adminInvites.createdAt,
  acceptedAt: adminInvites.acceptedAt,
  revokedAt: adminInvites.revokedAt,
};

const openInvite = and(isNull(adminInvites.acceptedAt), isNull(adminInvites.revokedAt));
const date = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

// ── Owner side (admin scope; RLS admin owner only) ──────────────────────────────────────────────────────────

/** Every admin (active first, owners first), through `admin_team()` (users rows aren't readable to the web role). */
// admin-scope: the team list of the admin console itself, owner only in the definer; callers wrap it in adminRead
export async function readAdminTeam(scope: AdminScope, tx: Transaction): Promise<AdminMember[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        user_id: string;
        name: string;
        email: string;
        role: AdminTeamRole;
        active: boolean;
        totp: boolean;
        passkeys: number;
        added_at: Date | string;
        invited_by_name: string | null;
        break_glass: boolean;
      }>(sql`SELECT * FROM public.admin_team()`),
    tx,
  );
  return [...rows].map((r) => ({
    userId: r.user_id,
    name: r.name,
    email: r.email,
    role: r.role,
    active: r.active,
    totp: r.totp,
    passkeys: r.passkeys,
    addedAt: date(r.added_at),
    invitedByName: r.invited_by_name,
    breakGlass: r.break_glass,
  }));
}

/** Open invites (not accepted, not revoked; expired ones included, flagged by the caller), newest first. */
// admin-scope: the admin team's own invites, owner only by RLS; callers wrap it in adminRead
export async function readOpenAdminInvites(
  scope: AdminScope,
  tx: Transaction,
): Promise<AdminInviteRecord[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select(INVITE)
        .from(adminInvites)
        .where(openInvite)
        .orderBy(sql`${adminInvites.createdAt} DESC`)
        .limit(200),
    tx,
  );
}

// admin-scope: one invite of the admin team by id, owner only by RLS, inside the caller's audited change
export async function readAdminInvite(
  scope: AdminScope,
  id: string,
  tx: Transaction,
): Promise<AdminInviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select(INVITE).from(adminInvites).where(eq(adminInvites.id, id)).limit(1),
    tx,
  );
  return row ?? null;
}

/** 'admin' (an active admin has this address), 'invited' (an open, unexpired invite) or null. */
// admin-scope: a yes/no about one address for the Invite form, owner only in the definer
export async function adminTeamHasEmail(
  scope: AdminScope,
  email: string,
  tx: Transaction,
): Promise<"admin" | "invited" | null> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ state: "admin" | "invited" | null }>(
        sql`SELECT public.admin_team_has_email(${email}) AS state`,
      ),
    tx,
  );
  return [...rows][0]?.state ?? null;
}

/** Locks the open invite for this address, if any (an expired one is revoked before a new invite). */
// admin-scope: the admin team's own invite for one address, owner only by RLS, inside the caller's change
export async function lockOpenAdminInviteFor(
  scope: AdminScope,
  email: string,
  tx: Transaction,
): Promise<AdminInviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(INVITE)
        .from(adminInvites)
        .where(and(eq(adminInvites.email, email), openInvite))
        .for("update")
        .limit(1),
    tx,
  );
  return row ?? null;
}

// admin-scope: a new admin team invite in the caller's name (guard: 72 h `join`, never for an active admin)
export async function insertAdminInvite(
  scope: AdminScope,
  input: { id: string; email: string; role: AdminTeamRole; tokenHash: string },
  tx: Transaction,
): Promise<AdminInviteRecord> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(adminInvites)
        .values({
          id: input.id,
          email: input.email,
          role: input.role,
          kind: "join",
          tokenHash: input.tokenHash,
          expiresAt: sql`now() + interval '72 hours'`,
          invitedBy: scope.userId,
        })
        .returning(INVITE),
    tx,
  );
  if (!row) throw new Error("insertAdminInvite: no row");
  return row;
}

/** Re-send: a new token hash and the invite's full life again (guard: 72 h `join`, 24 h `reenrol`). */
// admin-scope: one open invite of the admin team, owner only by RLS, inside the caller's audited change
export async function rotateAdminInviteToken(
  scope: AdminScope,
  id: string,
  tokenHash: string,
  tx: Transaction,
): Promise<AdminInviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(adminInvites)
        .set({
          tokenHash,
          expiresAt: sql`now() + CASE ${adminInvites.kind} WHEN 'reenrol' THEN interval '24 hours' ELSE interval '72 hours' END`,
          sendCount: sql`${adminInvites.sendCount} + 1`,
          enrolledUserId: null,
          enrolledSessionId: null,
          enrolledAt: null,
        })
        .where(and(eq(adminInvites.id, id), openInvite))
        .returning(INVITE),
    tx,
  );
  return row ?? null;
}

// admin-scope: one open invite of the admin team, owner only by RLS, inside the caller's audited change
export async function revokeAdminInviteRow(
  scope: AdminScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(adminInvites)
        .set({ revokedAt: sql`now()`, revokedBy: scope.userId })
        .where(and(eq(adminInvites.id, id), openInvite))
        .returning({ id: adminInvites.id }),
    tx,
  );
  return rows.length > 0;
}

/** Revokes every open invite `userId` sent (removal, or a demotion from owner; design check MEDIUM 7). */
// admin-scope: the admin team's own invites sent by one admin, owner only by RLS, inside the caller's change
export async function revokeAdminInvitesSentBy(
  scope: AdminScope,
  userId: string,
  tx: Transaction,
): Promise<number> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(adminInvites)
        .set({ revokedAt: sql`now()`, revokedBy: scope.userId })
        .where(and(eq(adminInvites.invitedBy, userId), openInvite))
        .returning({ id: adminInvites.id }),
    tx,
  );
  return rows.length;
}

/**
 * Revokes the open re-enrolment invite naming `userId` (a removal: a removed admin can't use it, and it would block
 * a later `join` invite to the same address, one open invite per address).
 */
// admin-scope: the admin team's own invites for one admin, owner only by RLS, inside the caller's removal
export async function revokeReenrolInvitesFor(
  scope: AdminScope,
  userId: string,
  tx: Transaction,
): Promise<number> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(adminInvites)
        .set({ revokedAt: sql`now()`, revokedBy: scope.userId })
        .where(and(eq(adminInvites.targetUserId, userId), openInvite))
        .returning({ id: adminInvites.id }),
    tx,
  );
  return rows.length;
}

export type LockedAdmin = {
  userId: string;
  role: AdminTeamRole;
  active: boolean;
  breakGlass: boolean;
};

/**
 * Locks one admin's row (FOR UPDATE) for a role change or removal. The team's own lock (the one the 0086 triggers
 * take) comes first, so a change that locks a row here can't deadlock with another owner's change: the last-owner
 * trigger is still the wall, this only keeps the lock order the same everywhere.
 */
// admin-scope: one row of the admin team, read under the owner's own scope (RLS) inside the caller's change
export async function lockAdminMember(
  scope: AdminScope,
  userId: string,
  tx: Transaction,
): Promise<LockedAdmin | null> {
  const [row] = await withScope(
    scope,
    async (q) => {
      await q.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('admin_owners', 0))`);
      return q
        .select({
          userId: adminMembers.userId,
          role: adminMembers.role,
          active: adminMembers.active,
          breakGlass: adminMembers.breakGlass,
        })
        .from(adminMembers)
        .where(eq(adminMembers.userId, userId))
        .for("update")
        .limit(1);
    },
    tx,
  );
  return row ?? null;
}

// admin-scope: role or active of one admin row (column grant + guards + the last-owner trigger)
export async function updateAdminMember(
  scope: AdminScope,
  userId: string,
  change: { role: AdminTeamRole } | { active: false },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(adminMembers)
        .set({ ...change, updatedAt: sql`now()` })
        .where(eq(adminMembers.userId, userId)),
    tx,
  );
}

export type ResetOutcome =
  | { status: "reset"; email: string; revokedInvites: number }
  | { status: "self" | "not_admin" | "sealed" | "password_reset" };

/** `admin_reset_second_factor` (design check HIGH 2): everything in the definer, in the caller's transaction. */
// admin-scope: the definer checks the caller is an active owner and the target an active admin, not themself
export async function resetAdminSecondFactorRow(
  scope: AdminScope,
  input: { userId: string; inviteId: string; tokenHash: string },
  tx: Transaction,
): Promise<ResetOutcome> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        status: "reset" | "self" | "not_admin" | "sealed" | "password_reset";
        email: string | null;
        revoked_invites: number;
      }>(
        sql`SELECT * FROM public.admin_reset_second_factor(${input.userId}::uuid, ${input.inviteId}::uuid, ${input.tokenHash})`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("resetAdminSecondFactorRow: no row");
  return r.status === "reset" && r.email
    ? { status: "reset", email: r.email, revokedInvites: r.revoked_invites }
    : { status: r.status === "reset" ? "not_admin" : r.status };
}

/** Recoveries `userId` opened that still wait for a second admin (removal cancels them; MEDIUM 7). */
// admin-scope: the state of recoveries opened by one admin, owner/support only by RLS, inside the removal
export async function openRecoveriesOpenedBy(
  scope: AdminScope,
  userId: string,
  tx: Transaction,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string }>(
        sql`SELECT id FROM account_recoveries WHERE opened_by = ${userId}::uuid AND status = 'open'`,
      ),
    tx,
  );
  return [...rows].map((r) => r.id);
}

// ── Worker (system scope) ─────────────────────────────────────────────────────────────────────────────────

/**
 * Every active admin owner except `exceptUserIds`, by account ID: who the owner alert is for, read in the change's own
 * transaction, so an owner removed right after it still hears of it.
 */
// admin-scope: the ids of the admin team's own owners; each caller audits the change these alerts are about
export async function readOtherOwnerIds(
  scope: AdminScope | AuthScope,
  exceptUserIds: readonly string[],
  tx: Transaction,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ id: adminMembers.userId })
        .from(adminMembers)
        .where(
          and(
            eq(adminMembers.role, "owner"),
            eq(adminMembers.active, true),
            notInArray(adminMembers.userId, [...exceptUserIds]),
          ),
        )
        .orderBy(adminMembers.userId)
        .limit(100),
    tx,
  );
  return rows.map((r) => r.id);
}

/** One owner's address for their alert (owner or not by now), or null once the account is erased. */
export async function readOwnerAlertEmail(
  scope: SystemScope,
  userId: string,
): Promise<string | null> {
  const [row] = await poolFor(scope)
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.erasedAt)))
    .limit(1);
  return row?.email ?? null;
}

/** Every active admin owner's address except `exceptUserIds`, by account ID (alerts queued before P5-14's one job per owner). */
export async function readOtherOwnerEmails(
  scope: SystemScope,
  exceptUserIds: readonly string[],
): Promise<string[]> {
  const rows = await poolFor(scope)
    .select({ email: users.email })
    .from(adminMembers)
    .innerJoin(users, eq(users.id, adminMembers.userId))
    .where(
      and(
        eq(adminMembers.role, "owner"),
        eq(adminMembers.active, true),
        notInArray(adminMembers.userId, [...exceptUserIds]),
        isNull(users.erasedAt),
      ),
    )
    .orderBy(adminMembers.userId)
    .limit(100);
  return rows.map((r) => r.email);
}

// ── Invitee side (auth scope; moz_admin_team definers) ──────────────────────────────────────────────────────

export type AdminInviteStatus = "open" | "expired" | "revoked" | "accepted" | "unknown";

export type AdminInvitePreview = {
  status: AdminInviteStatus;
  inviteId: string | null;
  role: AdminTeamRole | null;
  kind: AdminInviteKind | null;
  email: string | null;
  targetUserId: string | null;
  expiresAt: Date | null;
};

export async function previewAdminInvite(
  scope: AuthScope,
  tokenHash: string,
): Promise<AdminInvitePreview> {
  const rows = await poolFor(scope).execute<{
    status: AdminInviteStatus;
    invite_id: string | null;
    role: AdminTeamRole | null;
    kind: AdminInviteKind | null;
    email: string | null;
    target_user_id: string | null;
    expires_at: Date | string | null;
  }>(sql`SELECT * FROM public.admin_invite_preview(${tokenHash})`);
  const r = [...rows][0];
  if (!r) throw new Error("previewAdminInvite: no row");
  return {
    status: r.status,
    inviteId: r.invite_id,
    role: r.role,
    kind: r.kind,
    email: r.email,
    targetUserId: r.target_user_id,
    expiresAt: r.expires_at === null ? null : date(r.expires_at),
  };
}

/** Inside the caller's moz_auth transaction (the enrolment is audited with it). */
export async function markAdminInviteEnrolled(
  tx: Transaction,
  input: { tokenHash: string; userId: string; sessionId: string },
): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(
    sql`SELECT public.admin_invite_mark_enrolled(${input.tokenHash}, ${input.userId}::uuid, ${input.sessionId}::uuid) AS ok`,
  );
  return row?.ok === true;
}

export type AdminAcceptStatus =
  | "accepted"
  | "accepted_before"
  | "already_member"
  | "revoked"
  | "expired"
  | "wrong_account"
  | "no_totp"
  /** P5-14: their password was reset by an emailed link in the last 72 h and no second factor predates it. */
  | "password_reset"
  | "needs_sign_in"
  | "unknown";

export async function acceptAdminInviteRow(
  scope: AuthScope,
  input: { tokenHash: string; userId: string; sessionId: string; mfa: boolean },
  tx: Transaction,
): Promise<{
  status: AdminAcceptStatus;
  inviteId: string | null;
  role: AdminTeamRole | null;
  kind: AdminInviteKind | null;
  reactivated: boolean;
}> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        status: AdminAcceptStatus;
        invite_id: string | null;
        role: AdminTeamRole | null;
        kind: AdminInviteKind | null;
        reactivated: boolean;
      }>(
        sql`SELECT * FROM public.admin_invite_accept(${input.tokenHash}, ${input.userId}::uuid, ${input.sessionId}::uuid, ${input.mfa})`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("acceptAdminInviteRow: no row");
  return {
    status: r.status,
    inviteId: r.invite_id,
    role: r.role,
    kind: r.kind,
    reactivated: r.reactivated,
  };
}

/** Whether the account already has a verified second factor (a verified TOTP or any passkey; MEDIUM 4). */
export async function hasVerifiedFactor(scope: AuthScope, userId: string): Promise<boolean> {
  const [totp, passkey] = await Promise.all([
    poolFor(scope)
      .select({ id: twoFactors.id })
      .from(twoFactors)
      .where(and(eq(twoFactors.userId, userId), eq(twoFactors.verified, true)))
      .limit(1),
    poolFor(scope)
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(eq(passkeys.userId, userId))
      .limit(1),
  ]);
  return totp.length > 0 || passkey.length > 0;
}
