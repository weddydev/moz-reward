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
