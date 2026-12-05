/**
 * Staff invite link shapes (P2-04), shared by the invite page, the enrolment fetch header and the server. The
 * token is 32 random bytes as base64url (43 characters); the page rejects anything else before any lookup.
 */
export const INVITE_PATH = "/staff/invite";
/** Header the invite page sends with the two-factor enrolment calls (C-07: enrolment needs the invite). */
export const INVITE_HEADER = "x-moz-invite";
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const isInviteTokenShaped = (token: unknown): token is string =>
  typeof token === "string" && TOKEN_SHAPE.test(token);

export const inviteUrl = (appUrl: string, token: string): string => {
  const url = new URL(INVITE_PATH, appUrl);
  url.searchParams.set("token", token);
  return url.toString();
};

/** Days an invite stays open (resend starts the 7 days again). */
export const INVITE_DAYS = 7;

/**
 * Where the invite page sends someone once the invite is accepted. Joining a shop or the admin team ends every
 * session (a role change), so they sign in again with the password and the code. A finished admin re-enrolment
 * changes no role, but its session came from the invite-bound enrolment and isn't MFA-verified, so the admin
 * console would refuse it: it signs in again too, never straight to /admin (P2-15).
 */
export function inviteDonePath(
  accepted: { team: "shop" } | { team: "admin"; kind: "join" | "reenrol" },
): string {
  const home = accepted.team === "admin" ? "/admin" : "/dashboard";
  return `/staff/sign-in?joined=1&returnTo=${encodeURIComponent(home)}`;
}
