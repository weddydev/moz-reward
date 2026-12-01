import "server-only";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import { markInviteEnrolled, previewInvite } from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";

/**
 * C-07 (B-SEC-2; design check 30 Nov MEDIUM 6): a second factor is enrolled only under an open staff invite. The
 * Better Auth hooks call these for browser requests to `/two-factor/enable` and to `/two-factor/verify-totp` while
 * it would finish an enrolment, on any session that hasn't passed a second factor. The token comes from the
 * HttpOnly invite cookie (invite-cookie.ts). Kept apart from services/staff-invite.ts, which imports auth.ts.
 */
const SCOPE = authScope(
  "staff invite: may this account enrol a second factor under the held invite",
);

export async function inviteAllowsEnrolment(
  token: string | null,
  user: { id: string; email: string },
): Promise<boolean> {
  if (!token || !isInviteTokenShaped(token)) return false;
  const preview = await previewInvite(SCOPE, inviteTokenHash(token));
  return preview.status === "open" && preview.email === user.email.trim().toLowerCase();
}

/** After a successful enrolment verify carrying the invite: remember the user and the session it created. */
export async function recordInviteEnrolment(
  token: string,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  if (!isInviteTokenShaped(token)) return false;
  return markInviteEnrolled(SCOPE, inviteTokenHash(token), userId, sessionId);
}
