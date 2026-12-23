import "server-only";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import { poolFor } from "@/server/repos/_base";
import { hasVerifiedFactor, markAdminInviteEnrolled } from "@/server/repos/admin-team";
import { passwordResetHold } from "@/server/repos/password-reset";
import {
  accountForEmail,
  markInviteEnrolled,
  twoFactorId,
  undoEnrolment,
} from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { recordAudit } from "@/server/services/audit";
import { type HeldInvite, inviteUnusableFor, isStaffReenrol, lookupInvite } from "./invite-lookup";

/**
 * C-07 (B-SEC-2; design check 30 Nov MEDIUM 6): a second factor is enrolled only under an open invite, staff or (P2-15,
 * C-123) admin. The Better Auth hooks call these for browser requests to `/two-factor/enable` and to
 * `/two-factor/verify-totp` while it would finish an enrolment, on any session that hasn't passed a second factor. The
 * token comes from the HttpOnly invite cookie (invite-cookie.ts). Kept apart from services/staff-invite.ts, which
 * imports auth.ts.
 *
 * P2-15 design check MEDIUM 4: the invite allows enrolment only for an account with no verified factor (no verified
 * TOTP, no passkey), so an invite can never add a second factor beside one an attacker doesn't hold; a re-enrolment
 * invite only for the admin it names. Security review L-1: the invite page's by-kind rules (`inviteUnusableFor`) apply
 * here too, so a staff invite to an admin's address (e.g. after a second-factor reset) never enrols their factor.
 */
const SCOPE = authScope("invite: may this account enrol a second factor under the held invite");

/** The held invite that lets this account enrol a second factor now, or null. */
export async function enrolmentInvite(
  token: string | null,
  user: { id: string; email: string },
): Promise<HeldInvite | null> {
  if (!token || !isInviteTokenShaped(token)) return null;
  const held = await lookupInvite(SCOPE, inviteTokenHash(token));
  if (!held || held.preview.status !== "open") return null;
  if (held.preview.email !== user.email.trim().toLowerCase()) return null;
  const account = await accountForEmail(SCOPE, held.preview.email);
  if (!account || account.userId !== user.id || inviteUnusableFor(held, account)) return null;
  // P5-14 rule 5: an active team member enrols only under their own `reenrol`, never under another team's `join`.
  if (account.isActiveMember && !isStaffReenrol(held)) return null;
  if (await hasVerifiedFactor(SCOPE, user.id)) return null;
  return (await enrolmentHeld(user.id)) ? null : held;
}

/**
 * P5-14 (fu-A-pwreset rule 4): for 72 h after a password reset by emailed link nobody enrols a second factor under any
 * invite, or one mailbox would replace both. The mark-enrolled definers check it again.
 */
export async function enrolmentHeld(userId: string): Promise<boolean> {
  return (await passwordResetHold(SCOPE, userId)) !== null;
}

export async function inviteAllowsEnrolment(
  token: string | null,
  user: { id: string; email: string },
): Promise<boolean> {
  return (await enrolmentInvite(token, user)) !== null;
}

/**
 * P5-14 rule 4: whether the held token is this person's own open `reenrol` link. The database re-checks the target,
 * address, team, account and shop on every read (`staff_invite_preview`).
 */
export async function holdsReenrolLink(token: string | null, userId: string): Promise<boolean> {
  if (!token || !isInviteTokenShaped(token)) return false;
  const held = await lookupInvite(SCOPE, inviteTokenHash(token));
  return (
    held !== null &&
    isStaffReenrol(held) &&
    held.preview.status === "open" &&
    held.preview.targetUserId === userId
  );
}

/** What the auth hooks keep between letting an enrolment verify through and recording it. */
export type PendingEnrolment = {
  token: string;
  userId: string;
  /** The session the code is entered in; the library replaces it, except when the account's flag was already on. */
  sessionId: string;
  /** Under a `reenrol` an enrolment that can't be recorded is taken back; `factorId` is the row being verified. */
  reenrol: { factorId: string; inviteId: string | null } | null;
};

/** Null: under a `reenrol` with no authenticator row to name, so a failed enrolment could not be taken back. */
export async function pendingEnrolment(
  token: string,
  held: HeldInvite,
  session: { id: string; userId: string },
): Promise<PendingEnrolment | null> {
  const { id: sessionId, userId } = session;
  if (!isStaffReenrol(held)) return { token, userId, sessionId, reenrol: null };
  const factorId = await twoFactorId(SCOPE, userId);
  if (!factorId) return null;
  return { token, userId, sessionId, reenrol: { factorId, inviteId: held.preview.inviteId } };
}

/**
 * Takes back a `reenrol` enrolment that wasn't recorded (repos/staff.ts `undoEnrolment`). `sessionId`: the session it
 * ended in, or null when the verify itself failed (then only the account's flag is put right).
 */
export const takeBackEnrolment = (
  pending: PendingEnrolment,
  sessionId: string | null,
): Promise<void> =>
  undoEnrolment(SCOPE, {
    userId: pending.userId,
    factorId: sessionId ? (pending.reenrol?.factorId ?? null) : null,
    sessionId,
  });

/**
 * After a successful enrolment verify carrying the invite: remember the user and the session it created. An admin
 * invite's enrolment is audited in the same transaction (`admin.invite_enrolled`, design check LOW 6), and so is a shop
 * member's re-enrolment (`staff.second_factor_enrolled`, P5-14 rule 8).
 */
export async function recordInviteEnrolment(
  token: string,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  if (!isInviteTokenShaped(token)) return false;
  const hash = inviteTokenHash(token);
  const held = await lookupInvite(SCOPE, hash);
  if (!held) return false;
  if (isStaffReenrol(held)) {
    return poolFor(SCOPE).transaction(async (tx) => {
      const marked = await markInviteEnrolled(SCOPE, hash, userId, sessionId, tx);
      if (marked) {
        await recordAudit(tx, {
          actorId: userId,
          actorRole: "invitee",
          action: "staff.second_factor_enrolled",
          entity: "staff_invite",
          entityId: held.preview.inviteId,
          meta: { role: held.preview.role },
        });
      }
      return marked;
    });
  }
  if (held.source === "staff") return markInviteEnrolled(SCOPE, hash, userId, sessionId);
  return poolFor(SCOPE).transaction(async (tx) => {
    const marked = await markAdminInviteEnrolled(tx, { tokenHash: hash, userId, sessionId });
    if (marked) {
      await recordAudit(tx, {
        actorId: userId,
        actorRole: "invitee",
        action: "admin.invite_enrolled",
        entity: "admin_invite",
        entityId: held.preview.inviteId,
        meta: { kind: held.preview.kind, role: held.preview.role },
      });
    }
    return marked;
  });
}
