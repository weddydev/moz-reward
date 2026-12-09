import "server-only";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import { poolFor } from "@/server/repos/_base";
import { hasVerifiedFactor, markAdminInviteEnrolled } from "@/server/repos/admin-team";
import { accountForEmail, markInviteEnrolled } from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { recordAudit } from "@/server/services/audit";
import { inviteUnusableFor, lookupInvite } from "./invite-lookup";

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

export async function inviteAllowsEnrolment(
  token: string | null,
  user: { id: string; email: string },
): Promise<boolean> {
  if (!token || !isInviteTokenShaped(token)) return false;
  const held = await lookupInvite(SCOPE, inviteTokenHash(token));
  if (!held || held.preview.status !== "open") return false;
  if (held.preview.email !== user.email.trim().toLowerCase()) return false;
  const account = await accountForEmail(SCOPE, held.preview.email);
  if (!account || account.userId !== user.id || inviteUnusableFor(held, account)) return false;
  return !(await hasVerifiedFactor(SCOPE, user.id));
}

/**
 * After a successful enrolment verify carrying the invite: remember the user and the session it created. An admin
 * invite's enrolment is audited in the same transaction (`admin.invite_enrolled`, design check LOW 6).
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
