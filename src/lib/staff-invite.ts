/**
 * Staff invite link shapes (P2-04), shared by the invite page, the enrolment fetch header and the server. The
 * token is 32 random bytes as base64url (43 characters); the page rejects anything else before any lookup.
 */
export const INVITE_PATH = "/staff/invite";
/** Header the invite page sends with the two-factor enrolment calls (C-07: enrolment needs the invite). */
export const INVITE_HEADER = "x-moz-invite";
export const INVITE_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const isInviteTokenShaped = (token: unknown): token is string =>
  typeof token === "string" && INVITE_TOKEN_SHAPE.test(token);

export const inviteUrl = (appUrl: string, token: string): string => {
  const url = new URL(INVITE_PATH, appUrl);
  url.searchParams.set("token", token);
  return url.toString();
};

/** P5-14 (plan fu-A-pwreset rule 4): a used password link holds the person's invites back for 72 h. */
export const INVITE_RECENT_RESET =
  "Your password was changed with an emailed link in the last 3 days, so this invite can't be used yet. Open it again once the 3 days are up, or ask for a new one if it has expired.";

/** Days an invite stays open (resend starts the 7 days again). */
export const INVITE_DAYS = 7;

/**
 * Where the invite page sends someone once the invite is accepted. Joining a shop or the admin team ends every
 * session (a role change), so they sign in again with the password and the code. A finished re-enrolment after a
 * two-step reset (an admin's, P2-15, or a shop member's, P5-14) changes no role, but its session came from the
 * link-bound enrolment and isn't MFA-verified, so it signs in again too, never straight to /admin or /dashboard. The sign-in page's notice
 * says which: `joined=1` for a new member of the team, `reenrolled=1` for a re-enrolment (FOLLOWUPS P2-15 B2).
 */
export function inviteDonePath(accepted: {
  team: "shop" | "admin";
  kind: "join" | "reenrol";
}): string {
  const home = accepted.team === "admin" ? "/admin" : "/dashboard";
  const flag = accepted.kind === "reenrol" ? "reenrolled" : "joined";
  return `/staff/sign-in?${flag}=1&returnTo=${encodeURIComponent(home)}`;
}

const SIGN_IN_AGAIN = "Sign in with your password and the code from your app.";

/** The staff sign-in page's notice after an accepted invite (`inviteDonePath`), or null on a plain sign-in. */
export function inviteDoneNotice(params: { get(name: string): string | null }): string | null {
  if (params.get("reenrolled")) return `Two-step verification is set up again. ${SIGN_IN_AGAIN}`;
  if (params.get("joined")) return `You've joined the team. ${SIGN_IN_AGAIN}`;
  return null;
}
