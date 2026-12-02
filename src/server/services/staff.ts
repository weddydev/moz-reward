import "server-only";
import { newId } from "@/lib/id";
import { inviteUrl } from "@/lib/staff-invite";
import { consumeStepUp } from "@/server/auth/step-up";
import type { ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { sendTemplate, sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readAwardCap } from "@/server/repos/approvals";
import {
  type InviteRecord,
  insertInvite,
  lockOpenInviteFor,
  lockTeamMember,
  lockTeamMemberByUser,
  readInvite,
  readInviteSender,
  readOpenInvites,
  readTeam,
  revokeInviteRow,
  rotateInviteToken,
  type ShopRole,
  type TeamMember,
  teamMemberByEmail,
  updateTeamMember,
} from "@/server/repos/staff";
import { emailKey } from "@/server/security/email-key";
import { newInviteToken } from "@/server/security/invite-token";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";

/**
 * Staff page (P2-04, PRODUCT §2 + §14 Staff; design check 30 Nov in the P2-04 brief). Owners only (the actions'
 * requireShopRole, then RLS `shop_staff_owner_write` / `staff_invites_owner`). Every change is audited in its own
 * transaction. Role changes, deactivating an owner and transferring ownership need a fresh "staff-role" step-up
 * (the owner's authenticator code, SECURITY §2 re-auth), consumed last inside the transaction.
 *
 * The database is the guarantee for what must never happen: a shop without an active owner (trigger
 * `shop_staff_keep_an_owner`), a row added without an invite (no web INSERT on shop_staff), a member re-activated
 * from the web (guard). Session effects come from 0006: any role or active change ends that member's sessions, so
 * a deactivated member is refused on their next request and their open stream closes at the next heartbeat.
 */

export const INVITE_LIMITS = {
  /** Invites and re-sends per shop per day (the staff_invite email budget). */
  perShop: { max: 20, windowSec: 24 * 60 * 60 },
  /** Sends to one address from one shop per day (design check LOW: no spamming an address). */
  perAddress: { max: 3, windowSec: 24 * 60 * 60 },
} as const;

export const STAFF_MESSAGES = {
  alreadyOnTeam: "They're already on your team.",
  alreadyInvited: "They already have an invite waiting. Use Resend to send a new link.",
  limitRequired: "Set the most gold one award can carry without your approval.",
  limitOverCap: (cap: number) => `Use a limit between 1 and ${String(cap)} gold.`,
  ownerNoLimit: "Owners have no award limit.",
  notSelf: "You can't deactivate yourself. Transfer ownership first, or ask another owner.",
  lastOwner: "Your shop always needs an active owner. Make someone else an owner first.",
  sameRole: "They already have that role.",
  transferTarget: "Choose an active member of your team who isn't an owner.",
  stepUp: "Please confirm it's you with your authenticator app first.",
  busy: "Someone else changed your team at the same moment. Please try again.",
  inactive: "This member is deactivated. Send them a new invite to bring them back.",
} as const;

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const SERIALIZATION = new Set(["40001", "40P01"]);

function pgError(err: unknown): { code?: string; constraint?: string } {
  const e = err as {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
    cause?: { code?: unknown; constraint?: unknown; constraint_name?: unknown };
  };
  const src = e.cause ?? e;
  const code = typeof src.code === "string" ? src.code : undefined;
  const c = src.constraint_name ?? src.constraint;
  return { ...(code ? { code } : {}), ...(typeof c === "string" ? { constraint: c } : {}) };
}

/** Maps the team walls the database enforces to the owner's words; anything else is re-thrown. */
function teamWriteError(err: unknown): never {
  const { code, constraint } = pgError(err);
  if (code === CHECK_VIOLATION && constraint === "shop_staff_last_owner") {
    throw new AppError("VALIDATION", STAFF_MESSAGES.lastOwner);
  }
  if (code && SERIALIZATION.has(code)) throw new AppError("CONFLICT", STAFF_MESSAGES.busy);
  throw err;
}

/** Uses up the "staff-role" step-up grant. Callers run it last inside their transaction: no grant, nothing kept. */
async function requireStepUp(scope: ShopScope, sessionId: string | undefined): Promise<void> {
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  const granted = await consumeStepUp({
    sessionId,
    userId: scope.userId,
    shopId: scope.shopId,
    purpose: "staff-role",
  });
  if (!granted) throw new AppError("MFA_REQUIRED", STAFF_MESSAGES.stepUp);
}

async function checkStaffLimit(
  scope: ShopScope,
  limit: number | null,
  tx: Transaction,
): Promise<number> {
  if (limit === null)
    throw new AppError("VALIDATION", STAFF_MESSAGES.limitRequired, {
      perAwardLimit: [STAFF_MESSAGES.limitRequired],
    });
  const cap = await readAwardCap(scope, tx);
  if (limit < 1 || limit > cap.gold) {
    const message = STAFF_MESSAGES.limitOverCap(cap.gold);
    throw new AppError("VALIDATION", message, { perAwardLimit: [message] });
  }
  return limit;
}

// ── Reads ───────────────────────────────────────────────────────────────────────────────────────────────────

export type StaffPageData = {
  team: TeamMember[];
  invites: (InviteRecord & { expired: boolean })[];
  awardCapGold: number;
};

export async function readStaffPage(scope: ShopScope, now = new Date()): Promise<StaffPageData> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  return transaction(scope, async (tx) => {
    const [team, invites, cap] = await Promise.all([
      readTeam(scope, tx),
      readOpenInvites(scope, tx),
      readAwardCap(scope, tx),
    ]);
    return {
      team,
      invites: invites.map((i) => ({ ...i, expired: i.expiresAt.getTime() <= now.getTime() })),
      awardCapGold: cap.gold,
    };
  });
}

// ── Invites ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `emailSent`: the invite mail went now. `emailQueued`: today's email budget is used up (P2-11), so it goes out
 * after midnight UK by itself (a fresh link is made then); the owner doesn't need to resend.
 */
export type InviteResult = { inviteId: string; emailSent: boolean; emailQueued: boolean };

async function inviteLimits(scope: ShopScope, email: string): Promise<void> {
  await limitOrThrow({
    key: `staff-invite:shop:${scope.shopId}`,
    ...INVITE_LIMITS.perShop,
    onError: "closed",
  });
  await limitOrThrow({
    key: `staff-invite:address:${scope.shopId}:${emailKey(email)}`,
    ...INVITE_LIMITS.perAddress,
    onError: "closed",
  });
}

/**
 * Sends the invite email with the raw token, which exists only here and in the email (design check Q3). A failed
 * send is logged without the body or the link; the owner sees it and can re-send. Over today's email budget
 * (P2-11) the mail is queued instead: an `email:staff-invite` job with the invite id only, which makes a fresh
 * token when it sends (so no token waits in Redis or the outbox).
 */
async function deliverInvite(
  scope: ShopScope,
  invite: { id: string; email: string; role: ShopRole },
  token: string,
): Promise<Pick<InviteResult, "emailSent" | "emailQueued">> {
  try {
    const outcome = await sendTemplate("staff-invite", invite.email, async () => {
      const sender = await readInviteSender(scope);
      return {
        url: inviteUrl(env().APP_URL, token),
        shopName: sender.shopName,
        inviterName: sender.inviterName,
        role: invite.role,
      };
    });
    if (outcome.status === "deferred") {
      await transaction(scope, (tx) =>
        writeOutbox(scope, tx, "email", "staff-invite", { inviteId: invite.id }),
      );
      return { emailSent: false, emailQueued: true };
    }
    return { emailSent: outcome.status === "sent", emailQueued: false };
  } catch (err) {
    const status = (err as { status?: unknown }).status;
    log().error(
      {
        shopId: scope.shopId,
        errName: err instanceof Error ? err.name : "unknown",
        ...(typeof status === "number" ? { status } : {}),
      },
      "staff invite email not sent",
    );
    return { emailSent: false, emailQueued: false };
  }
}

/**
 * Job `email:staff-invite` (P2-11): an invite whose mail was over the day's budget. Runs as the owner who invited
 * (the outbox row's scope, RLS). Still open → a fresh token (the old one was never mailed), then the mail; over
 * the budget again → parked to the next UK day. Accepted, revoked or gone → nothing to send.
 */
export async function sendQueuedInvite(scope: ShopScope, inviteId: string): Promise<void> {
  const existing = await readInvite(scope, inviteId);
  if (!existing || existing.acceptedAt || existing.revokedAt) {
    log().info({ shopId: scope.shopId, inviteId }, "queued staff invite skipped: no longer open");
    return;
  }
  await sendTemplateFromJob("staff-invite", existing.email, async () => {
    const { token, hash } = newInviteToken();
    const row = await transaction(scope, async (tx) => {
      const rotated = await rotateInviteToken(scope, inviteId, hash, tx);
      if (rotated) {
        await audit(tx, {
          actor: scope,
          action: "staff.invite_sent_later",
          entity: "staff_invite",
          entityId: rotated.id,
          meta: { sendCount: rotated.sendCount },
        });
      }
      return rotated;
    });
    if (!row) throw new AppError("NOT_FOUND"); // closed in between: the job's retry finds it closed and stops
    const sender = await readInviteSender(scope);
    return {
      url: inviteUrl(env().APP_URL, token),
      shopName: sender.shopName,
      inviterName: sender.inviterName,
      role: row.role,
    };
  });
}

export async function inviteStaff(
  scope: ShopScope,
  input: {
    email: string;
    role: ShopRole;
    perAwardLimit: number | null;
    canRevealPhone: boolean;
    sessionId: string | undefined;
    ip: string;
  },
): Promise<InviteResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const email = input.email.trim().toLowerCase();
  await inviteLimits(scope, email);
  const { token, hash } = newInviteToken();
  let invite: InviteRecord;
  try {
    invite = await transaction(scope, async (tx) => {
      const limit =
        input.role === "staff" ? await checkStaffLimit(scope, input.perAwardLimit, tx) : null;
      const member = await teamMemberByEmail(scope, email, tx);
      if (member?.active) {
        throw new AppError("VALIDATION", STAFF_MESSAGES.alreadyOnTeam, {
          email: [STAFF_MESSAGES.alreadyOnTeam],
        });
      }
      const open = await lockOpenInviteFor(scope, email, tx);
      if (open && open.expiresAt.getTime() > Date.now()) {
        throw new AppError("VALIDATION", STAFF_MESSAGES.alreadyInvited, {
          email: [STAFF_MESSAGES.alreadyInvited],
        });
      }
      if (open) await revokeInviteRow(scope, open.id, tx);
      const row = await insertInvite(
        scope,
        {
          id: newId(),
          email,
          role: input.role,
          perAwardLimit: limit,
          canRevealPhone: input.role === "staff" && input.canRevealPhone,
          tokenHash: hash,
        },
        tx,
      );
      await audit(tx, {
        actor: scope,
        action: "staff.invite",
        entity: "staff_invite",
        entityId: row.id,
        meta: {
          role: row.role,
          perAwardLimit: row.perAwardLimit,
          revealPermission: row.canRevealPhone,
          replacedExpired: open?.id ?? null,
        },
        ip: input.ip,
      });
      // Granting the owner role is a role change: the step-up is used up last, so nothing is kept without it.
      if (input.role === "owner") await requireStepUp(scope, input.sessionId);
      return row;
    });
  } catch (err) {
    if (pgError(err).code === UNIQUE_VIOLATION) {
      throw new AppError("VALIDATION", STAFF_MESSAGES.alreadyInvited, {
        email: [STAFF_MESSAGES.alreadyInvited],
      });
    }
    throw err;
  }
  return { inviteId: invite.id, ...(await deliverInvite(scope, invite, token)) };
}

export async function resendInvite(
  scope: ShopScope,
  input: { inviteId: string; ip: string },
): Promise<InviteResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const existing = await readInvite(scope, input.inviteId);
  if (!existing || existing.acceptedAt || existing.revokedAt) throw new AppError("NOT_FOUND");
  await inviteLimits(scope, existing.email);
  const { token, hash } = newInviteToken();
  const invite = await transaction(scope, async (tx) => {
    const row = await rotateInviteToken(scope, input.inviteId, hash, tx);
    if (!row) throw new AppError("NOT_FOUND");
    await audit(tx, {
      actor: scope,
      action: "staff.invite_resent",
      entity: "staff_invite",
      entityId: row.id,
      meta: { sendCount: row.sendCount },
      ip: input.ip,
    });
    return row;
  });
  return { inviteId: invite.id, ...(await deliverInvite(scope, invite, token)) };
}

export async function revokeInvite(
  scope: ShopScope,
  input: { inviteId: string; ip: string },
): Promise<{ revoked: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  await transaction(scope, async (tx) => {
    if (!(await revokeInviteRow(scope, input.inviteId, tx))) throw new AppError("NOT_FOUND");
    await audit(tx, {
      actor: scope,
      action: "staff.invite_revoked",
      entity: "staff_invite",
      entityId: input.inviteId,
      ip: input.ip,
    });
  });
  return { revoked: true };
}

// ── Team ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Per-award limit and the phone permission (C-119). Neither touches sessions; both apply on the next use. */
export async function updateStaffMember(
  scope: ShopScope,
  input: { staffId: string; perAwardLimit: number; canRevealPhone: boolean; ip: string },
): Promise<{ saved: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  await transaction(scope, async (tx) => {
    const member = await lockTeamMember(scope, input.staffId, tx);
    if (!member) throw new AppError("NOT_FOUND");
    if (!member.active) throw new AppError("VALIDATION", STAFF_MESSAGES.inactive);
    if (member.role === "owner") throw new AppError("VALIDATION", STAFF_MESSAGES.ownerNoLimit);
    const limit = await checkStaffLimit(scope, input.perAwardLimit, tx);
    await updateTeamMember(
      scope,
      input.staffId,
      { perAwardLimit: limit, canRevealPhone: input.canRevealPhone },
      tx,
    );
    await audit(tx, {
      actor: scope,
      action: "staff.updated",
      entity: "shop_staff",
      entityId: input.staffId,
      meta: {
        perAwardLimit: { from: member.perAwardLimit, to: limit },
        // Named without "phone": the audit scrubber blanks any key that mentions one.
        revealPermission: { from: member.canRevealPhone, to: input.canRevealPhone },
      },
      ip: input.ip,
    });
  });
  return { saved: true };
}

export async function changeStaffRole(
  scope: ShopScope,
  input: {
    staffId: string;
    role: ShopRole;
    perAwardLimit: number | null;
    sessionId: string | undefined;
    ip: string;
  },
): Promise<{ saved: true; signedOut: boolean }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  let self = false;
  try {
    await transaction(scope, async (tx) => {
      const member = await lockTeamMember(scope, input.staffId, tx);
      if (!member) throw new AppError("NOT_FOUND");
      if (!member.active) throw new AppError("VALIDATION", STAFF_MESSAGES.inactive);
      if (member.role === input.role) throw new AppError("VALIDATION", STAFF_MESSAGES.sameRole);
      self = member.userId === scope.userId;
      const limit =
        input.role === "staff" ? await checkStaffLimit(scope, input.perAwardLimit, tx) : null;
      await updateTeamMember(
        scope,
        input.staffId,
        { role: input.role, perAwardLimit: limit, canRevealPhone: false },
        tx,
      );
      await audit(tx, {
        actor: scope,
        action: "staff.role_changed",
        entity: "shop_staff",
        entityId: input.staffId,
        meta: { from: member.role, to: input.role, perAwardLimit: limit },
        ip: input.ip,
      });
      await requireStepUp(scope, input.sessionId);
    });
  } catch (err) {
    teamWriteError(err);
  }
  return { saved: true, signedOut: self };
}

export async function deactivateStaffMember(
  scope: ShopScope,
  input: { staffId: string; sessionId: string | undefined; ip: string },
): Promise<{ deactivated: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  try {
    await transaction(scope, async (tx) => {
      const member = await lockTeamMember(scope, input.staffId, tx);
      if (!member) throw new AppError("NOT_FOUND");
      if (member.userId === scope.userId) throw new AppError("VALIDATION", STAFF_MESSAGES.notSelf);
      if (!member.active) throw new AppError("VALIDATION", STAFF_MESSAGES.inactive);
      await updateTeamMember(scope, input.staffId, { active: false }, tx);
      await audit(tx, {
        actor: scope,
        action: "staff.deactivated",
        entity: "shop_staff",
        entityId: input.staffId,
        meta: { role: member.role },
        ip: input.ip,
      });
      // Removing an owner is a role change (design check MEDIUM 8).
      if (member.role === "owner") await requireStepUp(scope, input.sessionId);
    });
  } catch (err) {
    teamWriteError(err);
  }
  return { deactivated: true };
}

/**
 * Hands the shop to an active staff member: they become the owner first, then the caller becomes staff (design check
 * LOW: promote before demote), with the platform cap as their award limit and no phone permission. One
 * transaction; both sessions end (0006), so the caller is sent to sign in again.
 */
export async function transferOwnership(
  scope: ShopScope,
  input: { staffId: string; sessionId: string | undefined; ip: string },
): Promise<{ transferred: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  try {
    await transaction(scope, async (tx) => {
      const target = await lockTeamMember(scope, input.staffId, tx);
      if (!target || !target.active || target.role !== "staff" || target.userId === scope.userId) {
        throw new AppError("VALIDATION", STAFF_MESSAGES.transferTarget);
      }
      const me = await lockTeamMemberByUser(scope, scope.userId, tx);
      if (!me || !me.active || me.role !== "owner") throw new AppError("FORBIDDEN");
      const cap = await readAwardCap(scope, tx);
      await updateTeamMember(
        scope,
        target.id,
        { role: "owner", perAwardLimit: null, canRevealPhone: false },
        tx,
      );
      await updateTeamMember(
        scope,
        me.id,
        { role: "staff", perAwardLimit: cap.gold, canRevealPhone: false },
        tx,
      );
      await audit(tx, {
        actor: scope,
        action: "staff.ownership_transferred",
        entity: "shop_staff",
        entityId: target.id,
        meta: { from: me.id, to: target.id, formerOwnerLimit: cap.gold },
        ip: input.ip,
      });
      await requireStepUp(scope, input.sessionId);
    });
  } catch (err) {
    teamWriteError(err);
  }
  return { transferred: true };
}
