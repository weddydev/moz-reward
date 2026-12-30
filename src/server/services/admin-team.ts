import "server-only";
import { type AdminTeamRole, type AdminTeamStepUpFor, adminTeamStepUp } from "@/lib/admin-team";
import { newId } from "@/lib/id";
import type { PasswordLink } from "@/lib/password-reset";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import { cancelRecovery } from "@/server/repos/account-recoveries";
import {
  type AdminInviteRecord,
  type AdminMember,
  adminTeamHasEmail,
  insertAdminInvite,
  lockAdminMember,
  lockOpenAdminInviteFor,
  openRecoveriesOpenedBy,
  readAdminInvite,
  readAdminTeam,
  readOpenAdminInvites,
  resetAdminSecondFactorRow,
  revokeAdminInviteRow,
  revokeAdminInvitesSentBy,
  revokeReenrolInvitesFor,
  rotateAdminInviteToken,
  updateAdminMember,
} from "@/server/repos/admin-team";
import { listAdminPasswordLinks } from "@/server/repos/password-reset";
import { emailKey } from "@/server/security/email-key";
import { newInviteToken } from "@/server/security/invite-token";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";

/*
 * The admin Team page (P2-15; PRODUCT §2 + §16; plan docs/phases/P2-15-plan.md §1–2, §7–9). Admin owner only: the
 * actions' requireAdminRole(['owner']), the check here, then RLS (`admin_invites_owner`, owner-only admin_members
 * updates) and the 0086 walls. Every change writes its audit row in its own transaction, mails through the outbox
 * (ids only; an invite's link token is minted when the job mails it) and, except revoking an invite, uses up a
 * TOTP step-up bound to its own purpose and the exact target, last inside the transaction (design check MEDIUM 3):
 * no grant, nothing kept.
 *
 * The database is the guarantee for what must never happen: no active admin owner left (trigger
 * `admin_members_keep_an_owner`, its own lock; HIGH 1), a team row without an invite, a removed admin re-activated
 * from the web, a `join` invite for an active admin or a re-enrolment invite from the web (guard; MEDIUM 4). Session
 * effects come from 0006: any role or active change ends that admin's sessions.
 */

export const ADMIN_TEAM_LIMITS = {
  /** Invites and re-sends per admin owner (plan §7). */
  invites: { max: 10, windowSec: 60 * 60 },
  /** Role changes, removals and second-factor resets per admin owner (plan §7). */
  changes: { max: 20, windowSec: 60 * 60 },
} as const;

export const ADMIN_TEAM_MESSAGES = {
  alreadyAdmin: "They're already on the admin team.",
  alreadyInvited: "They already have an invite waiting. Use Resend to send a new link.",
  lastOwner: "There must always be an admin owner.",
  busy: "The team changed while you were saving. Try again.",
  sameRole: "They already have that role.",
  removed: "This admin was removed. Send them a new invite to bring them back.",
  notAdmin: "That person isn't an active admin.",
  resetSelf: "You can't reset your own two-step verification. Ask another admin owner.",
  resetAfterPassword:
    "Their password was reset by email in the last 3 days, so their two-step can't be reset yet.",
  inviteClosed: "This invite is no longer open.",
  stepUp: "Please confirm it's you with your authenticator app first.",
  breakGlass:
    "The break-glass account can't be changed here. It's managed on the server (see the runbook).",
} as const;

const { CHECK_VIOLATION, INSUFFICIENT_PRIVILEGE, UNIQUE_VIOLATION } = PG;
const SERIALIZATION = new Set(["40001", "40P01"]);

/** Maps the walls the database enforces to the owner's words; anything else is re-thrown (exported for its test). */
export function adminTeamWriteError(err: unknown): never {
  const { code, constraint } = pgError(err);
  if (code === CHECK_VIOLATION && constraint === "admin_members_last_owner") {
    throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.lastOwner);
  }
  if (code === CHECK_VIOLATION && constraint === "admin_invites_already_admin") {
    throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.alreadyAdmin, {
      email: [ADMIN_TEAM_MESSAGES.alreadyAdmin],
    });
  }
  if (code === UNIQUE_VIOLATION && constraint === "admin_invites_open_uq") {
    throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.alreadyInvited, {
      email: [ADMIN_TEAM_MESSAGES.alreadyInvited],
    });
  }
  // P5-07 (LOW-14): the database's seal on the break-glass row, should a caller ever skip the check below.
  if (code === INSUFFICIENT_PRIVILEGE && constraint === "admin_members_break_glass_sealed") {
    throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.breakGlass);
  }
  if (code && SERIALIZATION.has(code)) throw new AppError("CONFLICT", ADMIN_TEAM_MESSAGES.busy);
  throw err;
}

function requireOwner(scope: AdminScope): void {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
}

/** The step-up's purpose and target for one change (used by the step-up action and here, so they always agree). */
export function teamStepUpTarget(
  f:
    | { action: "invite"; email: string; role: AdminTeamRole }
    | Exclude<AdminTeamStepUpFor, { action: "invite" }>,
): ReturnType<typeof adminTeamStepUp> {
  return f.action === "invite"
    ? adminTeamStepUp({ action: "invite", emailKey: emailKey(f.email), role: f.role })
    : adminTeamStepUp(f);
}

/** Uses up the change's step-up grant. Called last inside the transaction: no grant, nothing kept. */
async function requireStepUp(
  scope: AdminScope,
  sessionId: string | undefined,
  f: Parameters<typeof teamStepUpTarget>[0],
): Promise<void> {
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  const granted = await consumeStepUp({ sessionId, userId: scope.userId, ...teamStepUpTarget(f) });
  if (!granted) throw new AppError("MFA_REQUIRED", ADMIN_TEAM_MESSAGES.stepUp);
}

async function limit(scope: AdminScope, kind: keyof typeof ADMIN_TEAM_LIMITS): Promise<void> {
  await limitOrThrow({
    key: `admin-team:${kind}:${scope.userId}`,
    ...ADMIN_TEAM_LIMITS[kind],
    onError: "closed",
  });
}

const normalise = (email: string): string => email.trim().toLowerCase();

// ── Read ────────────────────────────────────────────────────────────────────────────────────────────────────

export type AdminTeamPage = {
  members: AdminMember[];
  /** P5-14: how the last password link an admin owner sent each of them stands. */
  passwordLinks: Map<string, PasswordLink>;
  invites: (AdminInviteRecord & { expired: boolean })[];
};

/** The Team page: every admin and the open invites (one `admin.read`). */
// admin-scope: the admin console's own team, owner only (definer + RLS), audited by adminRead
export async function readAdminTeamPage(
  scope: AdminScope,
  now = new Date(),
): Promise<AdminTeamPage> {
  requireOwner(scope);
  return adminRead(scope, { entity: "admin_member", reason: "team" }, async (tx) => {
    const members = await readAdminTeam(scope, tx);
    const invites = await readOpenAdminInvites(scope, tx);
    const passwordLinks = await listAdminPasswordLinks(
      scope,
      tx,
      members.map((m) => m.userId),
    );
    return {
      members,
      passwordLinks,
      invites: invites.map((i) => ({ ...i, expired: i.expiresAt.getTime() <= now.getTime() })),
    };
  });
}

// ── Invites ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The mail is queued (outbox); it goes with a fresh link as soon as the worker picks it up. */
export type AdminInviteResult = { inviteId: string; emailQueued: true };

/**
 * Invites `email` to the admin team as `role` (a 72 h `join` invite). An active admin's address, or one with an open
 * invite, gets a friendly refusal; the guard and the unique index are the walls. An expired open invite is revoked
 * and replaced. Inviting an owner alerts every other active owner.
 */
// admin-scope: an audited change to the admin team's own invites, behind a step-up bound to the address and role
export async function inviteAdmin(
  scope: AdminScope,
  input: { email: string; role: AdminTeamRole; sessionId: string | undefined; ip: string },
): Promise<AdminInviteResult> {
  requireOwner(scope);
  const email = normalise(input.email);
  await limit(scope, "invites");
  // Stored as the invite's first hash, never mailed: the job mints the token it sends.
  const { hash } = newInviteToken();
  try {
    const row = await transaction(scope, async (tx) => {
      if ((await adminTeamHasEmail(scope, email, tx)) === "admin") {
        throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.alreadyAdmin, {
          email: [ADMIN_TEAM_MESSAGES.alreadyAdmin],
        });
      }
      const open = await lockOpenAdminInviteFor(scope, email, tx);
      if (open && open.expiresAt.getTime() > Date.now()) {
        throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.alreadyInvited, {
          email: [ADMIN_TEAM_MESSAGES.alreadyInvited],
        });
      }
      if (open) await revokeAdminInviteRow(scope, open.id, tx);
      const created = await insertAdminInvite(
        scope,
        { id: newId(), email, role: input.role, tokenHash: hash },
        tx,
      );
      await writeOutbox(scope, tx, "email", "admin-invite", { inviteId: created.id });
      if (input.role === "owner") {
        await writeOutbox(scope, tx, "email", "admin-owner-alert", {
          event: "owner_invited",
          exceptUserId: scope.userId,
        });
      }
      await audit(tx, {
        actor: scope,
        action: "admin.invite",
        entity: "admin_invite",
        entityId: created.id,
        meta: { role: created.role, kind: created.kind, replacedExpired: open?.id ?? null },
        ip: input.ip,
      });
      await requireStepUp(scope, input.sessionId, {
        action: "invite",
        email,
        role: input.role,
      });
      return created;
    });
    return { inviteId: row.id, emailQueued: true };
  } catch (err) {
    adminTeamWriteError(err);
  }
}

/** Re-send: a new link at once (the old one dies) and the invite's full life again; the job mails a fresh one. */
// admin-scope: an audited re-send of one admin team invite, behind a step-up bound to it
export async function resendAdminInvite(
  scope: AdminScope,
  input: { inviteId: string; sessionId: string | undefined; ip: string },
): Promise<AdminInviteResult> {
  requireOwner(scope);
  await limit(scope, "invites");
  const { hash } = newInviteToken();
  const row = await transaction(scope, async (tx) => {
    const existing = await readAdminInvite(scope, input.inviteId, tx);
    if (!existing || existing.acceptedAt || existing.revokedAt) {
      throw new AppError("NOT_FOUND", ADMIN_TEAM_MESSAGES.inviteClosed);
    }
    const rotated = await rotateAdminInviteToken(scope, input.inviteId, hash, tx);
    if (!rotated) throw new AppError("NOT_FOUND", ADMIN_TEAM_MESSAGES.inviteClosed);
    await writeOutbox(scope, tx, "email", "admin-invite", { inviteId: rotated.id });
    await audit(tx, {
      actor: scope,
      action: "admin.invite_resent",
      entity: "admin_invite",
      entityId: rotated.id,
      meta: { kind: rotated.kind, sendCount: rotated.sendCount },
      ip: input.ip,
    });
    await requireStepUp(scope, input.sessionId, { action: "resend", inviteId: rotated.id });
    return rotated;
  });
  return { inviteId: row.id, emailQueued: true };
}

/** Revokes an open invite (no step-up: it only removes access). */
// admin-scope: an audited revoke of one admin team invite
export async function revokeAdminInvite(
  scope: AdminScope,
  input: { inviteId: string; ip: string },
): Promise<{ revoked: true }> {
  requireOwner(scope);
  await transaction(scope, async (tx) => {
    if (!(await revokeAdminInviteRow(scope, input.inviteId, tx))) {
      throw new AppError("NOT_FOUND", ADMIN_TEAM_MESSAGES.inviteClosed);
    }
    await audit(tx, {
      actor: scope,
      action: "admin.invite_revoked",
      entity: "admin_invite",
      entityId: input.inviteId,
      ip: input.ip,
    });
  });
  return { revoked: true };
}

// ── Team changes ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Changes an admin's role. A demotion from owner also revokes the open invites that admin sent (MEDIUM 7). The
 * target is mailed and signed out (0006); demoting yourself signs you out too. The writes the owner's RLS needs run
 * before the row changes, so a self-demotion still records them.
 */
// admin-scope: an audited change to one admin's role, behind a step-up bound to the admin and the new role
export async function changeAdminRole(
  scope: AdminScope,
  input: { userId: string; role: AdminTeamRole; sessionId: string | undefined; ip: string },
): Promise<{ saved: true; signedOut: boolean }> {
  requireOwner(scope);
  await limit(scope, "changes");
  try {
    await transaction(scope, async (tx) => {
      const member = await lockAdminMember(scope, input.userId, tx);
      if (!member) throw new AppError("NOT_FOUND", ADMIN_TEAM_MESSAGES.notAdmin);
      if (!member.active) throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.removed);
      if (member.breakGlass) throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.breakGlass);
      if (member.role === input.role)
        throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.sameRole);
      const revokedInvites =
        member.role === "owner" ? await revokeAdminInvitesSentBy(scope, input.userId, tx) : 0;
      await writeOutbox(scope, tx, "email", "admin-team-notice", {
        userId: input.userId,
        notice: "role-changed",
        role: input.role,
      });
      if (member.role === "owner" || input.role === "owner") {
        await writeOutbox(scope, tx, "email", "admin-owner-changed", {
          change: input.role === "owner" ? "owner_promoted" : "owner_demoted",
          userId: input.userId,
          exceptUserId: scope.userId,
        });
      }
      await audit(tx, {
        actor: scope,
        action: "admin.role_changed",
        entity: "admin_member",
        entityId: input.userId,
        meta: { from: member.role, to: input.role, revokedInvites },
        ip: input.ip,
      });
      await updateAdminMember(scope, input.userId, { role: input.role }, tx);
      await requireStepUp(scope, input.sessionId, {
        action: "role",
        userId: input.userId,
        role: input.role,
      });
    });
  } catch (err) {
    adminTeamWriteError(err);
  }
  return { saved: true, signedOut: input.userId === scope.userId };
}

/**
 * Removes an admin (deactivates the row; they come back only through a new invite). Also revokes the open invites
 * they sent and the re-enrolment invite naming them, and cancels the account recoveries they opened that still wait
 * for a second admin (MEDIUM 7). The target is mailed and signed out (0006).
 */
// admin-scope: an audited removal of one admin, behind a step-up bound to that admin
export async function removeAdmin(
  scope: AdminScope,
  input: { userId: string; sessionId: string | undefined; ip: string },
): Promise<{ removed: true; signedOut: boolean }> {
  requireOwner(scope);
  await limit(scope, "changes");
  try {
    await transaction(scope, async (tx) => {
      const member = await lockAdminMember(scope, input.userId, tx);
      if (!member) throw new AppError("NOT_FOUND", ADMIN_TEAM_MESSAGES.notAdmin);
      if (!member.active) throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.removed);
      if (member.breakGlass) throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.breakGlass);
      const revokedInvites =
        (await revokeAdminInvitesSentBy(scope, input.userId, tx)) +
        (await revokeReenrolInvitesFor(scope, input.userId, tx));
      let cancelledRecoveries = 0;
      for (const recoveryId of await openRecoveriesOpenedBy(scope, input.userId, tx)) {
        const r = await cancelRecovery(scope, tx, recoveryId, null);
        if (r.outcome !== "cancelled") continue;
        cancelledRecoveries += 1;
        await audit(tx, {
          actor: scope,
          action: "recovery.cancelled",
          entity: "user",
          entityId: r.userId,
          meta: { recoveryId, reason: "opener_removed" },
          ip: input.ip,
        });
      }
      await writeOutbox(scope, tx, "email", "admin-team-notice", {
        userId: input.userId,
        notice: "removed",
      });
      if (member.role === "owner") {
        await writeOutbox(scope, tx, "email", "admin-owner-changed", {
          change: "owner_removed",
          userId: input.userId,
          exceptUserId: scope.userId,
        });
      }
      await audit(tx, {
        actor: scope,
        action: "admin.removed",
        entity: "admin_member",
        entityId: input.userId,
        meta: { role: member.role, revokedInvites, cancelledRecoveries },
        ip: input.ip,
      });
      await updateAdminMember(scope, input.userId, { active: false }, tx);
      await requireStepUp(scope, input.sessionId, { action: "remove", userId: input.userId });
    });
  } catch (err) {
    adminTeamWriteError(err);
  }
  return { removed: true, signedOut: input.userId === scope.userId };
}

const RESET_REFUSED = {
  self: ADMIN_TEAM_MESSAGES.resetSelf,
  sealed: ADMIN_TEAM_MESSAGES.breakGlass,
  password_reset: ADMIN_TEAM_MESSAGES.resetAfterPassword,
  not_admin: ADMIN_TEAM_MESSAGES.notAdmin,
} as const;

/**
 * Resets another active admin's second factor (HIGH 2, MEDIUM 9): in the `admin_reset_second_factor` definer, TOTP
 * and backup codes, passkeys, trust-device records and sessions go, earlier re-enrolment invites are revoked and a new
 * 24 h one is added; the job mails its link; every other owner is alerted. Never one's own.
 */
// admin-scope: an audited reset of one admin's second factor, behind a step-up bound to that admin
export async function resetAdminSecondFactor(
  scope: AdminScope,
  input: { userId: string; sessionId: string | undefined; ip: string },
): Promise<{ reset: true; inviteId: string }> {
  requireOwner(scope);
  if (input.userId === scope.userId) {
    throw new AppError("VALIDATION", ADMIN_TEAM_MESSAGES.resetSelf);
  }
  await limit(scope, "changes");
  const { hash } = newInviteToken();
  const inviteId = newId();
  let refused: keyof typeof RESET_REFUSED | null = null;
  try {
    refused = await transaction(scope, async (tx) => {
      const r = await resetAdminSecondFactorRow(
        scope,
        { userId: input.userId, inviteId, tokenHash: hash },
        tx,
      );
      if (r.status !== "reset") {
        // The definer changed nothing: only the refusal is written (P5-14, plan fu-A-pwreset rule 10).
        await audit(tx, {
          actor: scope,
          action: "admin.second_factor_reset_refused",
          entity: "admin_member",
          entityId: input.userId,
          meta: { reason: r.status },
          ip: input.ip,
        });
        return r.status;
      }
      await writeOutbox(scope, tx, "email", "admin-invite", { inviteId });
      await writeOutbox(scope, tx, "email", "admin-owner-alert", {
        event: "second_factor_reset",
        exceptUserId: scope.userId,
      });
      await audit(tx, {
        actor: scope,
        action: "admin.second_factor_reset",
        entity: "admin_member",
        entityId: input.userId,
        meta: { inviteId, revokedInvites: r.revokedInvites },
        ip: input.ip,
      });
      await requireStepUp(scope, input.sessionId, { action: "reset", userId: input.userId });
      return null;
    });
  } catch (err) {
    // A deadlock with an enrolment being recorded: "try again" (P5-14, security review LOW).
    adminTeamWriteError(err);
  }
  if (refused) {
    throw new AppError(
      refused === "not_admin" ? "NOT_FOUND" : "VALIDATION",
      RESET_REFUSED[refused],
    );
  }
  return { reset: true, inviteId };
}
