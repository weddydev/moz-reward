import "server-only";
import { newId } from "@/lib/id";
import { inviteUrl } from "@/lib/staff-invite";
import { consumeStepUp, hasStepUp, type ShopStepUpTarget } from "@/server/auth/step-up";
import { readsAsOwner, type ShopReadScope, type ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { sendTemplate } from "@/server/emails/send";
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
import { assertPlanAllows } from "./plan-guard";

/**
 * Staff page (P2-04, PRODUCT §2 + §14 Staff; design check 30 Nov in the P2-04 brief). Owners only (the actions'
 * requireShopRole, then RLS `shop_staff_owner_write` / `staff_invites_owner`). Every change is audited in its own
 * transaction. Inviting an owner (or re-sending that invite), role changes, deactivating an owner and transferring ownership need a fresh "staff-role" step-up
 * (the owner's authenticator code, SECURITY §2 re-auth), letting staff see phone numbers a "staff-reveal" one (P5-14);
 * each is consumed last inside the transaction.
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

const { CHECK_VIOLATION, UNIQUE_VIOLATION } = PG;
const SERIALIZATION = new Set(["40001", "40P01"]);

/** Maps the team walls the database enforces to the owner's words; anything else is re-thrown. */
function teamWriteError(err: unknown): never {
  const { code, constraint } = pgError(err);
  if (code === CHECK_VIOLATION && constraint === "shop_staff_last_owner") {
    throw new AppError("VALIDATION", STAFF_MESSAGES.lastOwner);
  }
  if (code && SERIALIZATION.has(code)) throw new AppError("CONFLICT", STAFF_MESSAGES.busy);
  throw err;
}

type TeamStepUpPurpose = Extract<ShopStepUpTarget["purpose"], "staff-role" | "staff-reveal">;

function stepUpTarget(
  scope: ShopScope,
  sessionId: string | undefined,
  purpose: TeamStepUpPurpose,
): ShopStepUpTarget {
  if (!sessionId) throw new AppError("REAUTH_REQUIRED");
  return { sessionId, userId: scope.userId, shopId: scope.shopId, purpose };
}

/** Uses up the step-up grant for `purpose`. Callers run it last inside their transaction: no grant, nothing kept. */
async function requireStepUp(
  scope: ShopScope,
  sessionId: string | undefined,
  purpose: TeamStepUpPurpose,
): Promise<void> {
  const granted = await consumeStepUp(stepUpTarget(scope, sessionId, purpose));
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

type InviteGrants = { role: ShopRole; canRevealPhone: boolean };

/** An invite's step-up: the owner role takes the owner's own code; a staff invite only when it shows phone numbers. */
function inviteStepUpPurpose(invite: InviteGrants): TeamStepUpPurpose | null {
  if (invite.role === "owner") return "staff-role";
  return invite.canRevealPhone ? "staff-reveal" : null;
}

/**
 * Before the invite limits are counted: a try without a fresh code is refused here, so it uses up none of them
 * (P5-14). Only a look: `requireInviteStepUp` still uses the code up, last in the transaction.
 */
async function refuseInviteWithoutStepUp(
  scope: ShopScope,
  sessionId: string | undefined,
  invite: InviteGrants,
): Promise<void> {
  const purpose = inviteStepUpPurpose(invite);
  if (purpose && !(await hasStepUp(stepUpTarget(scope, sessionId, purpose))))
    throw new AppError("MFA_REQUIRED", STAFF_MESSAGES.stepUp);
}

async function requireInviteStepUp(
  scope: ShopScope,
  sessionId: string | undefined,
  invite: InviteGrants,
): Promise<void> {
  const purpose = inviteStepUpPurpose(invite);
  if (purpose) await requireStepUp(scope, sessionId, purpose);
}

// ── Reads ───────────────────────────────────────────────────────────────────────────────────────────────────

export type StaffPageData = {
  team: TeamMember[];
  invites: (InviteRecord & { expired: boolean })[];
  awardCapGold: number;
};

export async function readStaffPage(
  scope: ShopReadScope,
  now = new Date(),
): Promise<StaffPageData> {
  if (!readsAsOwner(scope)) throw new AppError("FORBIDDEN");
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
  await refuseInviteWithoutStepUp(scope, input.sessionId, input);
  await inviteLimits(scope, email);
  const { token, hash } = newInviteToken();
  let invite: InviteRecord;
  try {
    invite = await transaction(scope, async (tx) => {
      await assertPlanAllows(scope, tx, "staff-invite"); // P2-10: no staff invites while restricted
      const limit =
        input.role === "staff" ? await checkStaffLimit(scope, input.perAwardLimit, tx) : null;
      const member = await teamMemberByEmail(scope, email, tx);
      if (member?.active) {
        throw new AppError("VALIDATION", STAFF_MESSAGES.alreadyOnTeam, {
          email: [STAFF_MESSAGES.alreadyOnTeam],
        });
      }
      const open = await lockOpenInviteFor(scope, email, tx);
      // Not on the team, so an open `reenrol` is a leftover of someone removed after a two-step reset: replaced (P5-14).
      if (open?.kind === "join" && open.expiresAt.getTime() > Date.now()) {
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
          replacedExpired: open?.kind === "join" ? open.id : null,
          ...(open?.kind === "reenrol" ? { replacedReenrol: open.id } : {}),
        },
        ip: input.ip,
      });
      // Granting the owner role is a role change, and phone numbers are personal data (P5-14): the step-up is used
      // up last, so nothing is kept without it.
      await requireInviteStepUp(scope, input.sessionId, row);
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
  input: { inviteId: string; sessionId: string | undefined; ip: string },
): Promise<InviteResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const existing = await readInvite(scope, input.inviteId);
  // A two-step set-up link is only ever sent by the admin owner who reset them (P5-14).
  if (!existing || existing.kind !== "join" || existing.acceptedAt || existing.revokedAt)
    throw new AppError("NOT_FOUND");
  await refuseInviteWithoutStepUp(scope, input.sessionId, existing);
  await inviteLimits(scope, existing.email);
  const { token, hash } = newInviteToken();
  const invite = await transaction(scope, async (tx) => {
    await assertPlanAllows(scope, tx, "staff-invite"); // P2-10: a re-send is an invite too
    const row = await rotateInviteToken(scope, input.inviteId, hash, tx);
    if (!row) throw new AppError("NOT_FOUND");
    await audit(tx, {
      actor: scope,
      action: "staff.invite_resent",
      entity: "staff_invite",
      entityId: row.id,
      meta: { sendCount: row.sendCount, role: row.role, revealPermission: row.canRevealPhone },
      ip: input.ip,
    });
    // A fresh link grants the owner role, or the phone permission, again, even after it expired: as inviting did.
    await requireInviteStepUp(scope, input.sessionId, row);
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

/**
 * Per-award limit, the phone permission (C-119) and the offers permission (P3-04; unchanged when not sent). None
 * touches sessions; each applies on the next use (the offers one is read live by every offer action and by RLS).
 * Turning the phone permission on needs the step-up (P5-14); keeping it, or turning it off, doesn't.
 */
export async function updateStaffMember(
  scope: ShopScope,
  input: {
    staffId: string;
    perAwardLimit: number;
    canRevealPhone: boolean;
    canManageOffers?: boolean;
    sessionId?: string | undefined;
    ip: string;
  },
): Promise<{ saved: true }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  await transaction(scope, async (tx) => {
    await assertPlanAllows(scope, tx, "dashboard-edit"); // P2-10: read-only while restricted
    const member = await lockTeamMember(scope, input.staffId, tx);
    if (!member) throw new AppError("NOT_FOUND");
    if (!member.active) throw new AppError("VALIDATION", STAFF_MESSAGES.inactive);
    if (member.role === "owner") throw new AppError("VALIDATION", STAFF_MESSAGES.ownerNoLimit);
    const limit = await checkStaffLimit(scope, input.perAwardLimit, tx);
    const offers = input.canManageOffers ?? member.canManageOffers;
    await updateTeamMember(
      scope,
      input.staffId,
      { perAwardLimit: limit, canRevealPhone: input.canRevealPhone, canManageOffers: offers },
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
        offersPermission: { from: member.canManageOffers, to: offers },
      },
      ip: input.ip,
    });
    if (input.canRevealPhone && !member.canRevealPhone)
      await requireStepUp(scope, input.sessionId, "staff-reveal");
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
      await assertPlanAllows(scope, tx, "dashboard-edit"); // P2-10: read-only while restricted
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
      await requireStepUp(scope, input.sessionId, "staff-role");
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
      if (member.role === "owner") await requireStepUp(scope, input.sessionId, "staff-role");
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
      await requireStepUp(scope, input.sessionId, "staff-role");
    });
  } catch (err) {
    teamWriteError(err);
  }
  return { transferred: true };
}
