import "server-only";
import type { AuthScope } from "@/server/authz/scope";
import { type AdminInvitePreview, previewAdminInvite } from "@/server/repos/admin-team";
import { type accountForEmail, type InvitePreview, previewInvite } from "@/server/repos/staff";

/**
 * Which invite a held token belongs to (P2-15, C-123): staff and admin invites share the token shape and the invite
 * page, and each token is unique random, so it is looked up in `staff_invites`, then in `admin_invites`. Null when
 * neither knows it.
 */
export type HeldInvite =
  | { source: "staff"; hash: string; preview: InvitePreview }
  | { source: "admin"; hash: string; preview: AdminInvitePreview };

export async function lookupInvite(scope: AuthScope, hash: string): Promise<HeldInvite | null> {
  const staff = await previewInvite(scope, hash);
  if (staff.status !== "unknown") return { source: "staff", hash, preview: staff };
  const admin = await previewAdminInvite(scope, hash);
  if (admin.status !== "unknown") return { source: "admin", hash, preview: admin };
  return null;
}

/** The account at an invite's address, as `accountForEmail` reads it. */
export type InviteAccount = NonNullable<Awaited<ReturnType<typeof accountForEmail>>>;

/** P5-14: a shop member's re-enrolment link, made by an admin owner's two-step reset. */
export const isStaffReenrol = (held: HeldInvite): boolean =>
  held.source === "staff" && held.preview.kind === "reenrol";

/**
 * Whether this account may not use this invite at all (P2-15 design check L4, by invite kind): a staff invite never for
 * an admin; an admin `join` invite not for an active admin (a removed admin re-joins); a re-enrolment invite only for
 * its target, who must be an active admin. Shared by the invite page's steps and the C-07 enrolment gate (security
 * review L-1: a staff invite to a reset admin's address must not enrol their second factor). P5-14: a shop member's
 * `reenrol` only for the active member it names.
 */
export function inviteUnusableFor(held: HeldInvite, account: InviteAccount | null): boolean {
  if (held.source === "staff") {
    if (account?.isAdmin) return true;
    if (held.preview.kind === "join") return false;
    return !account || account.userId !== held.preview.targetUserId || !account.isActiveMember;
  }
  if (held.preview.kind === "reenrol") {
    return !account || account.userId !== held.preview.targetUserId || !account.isActiveAdmin;
  }
  return account?.isActiveAdmin === true;
}
