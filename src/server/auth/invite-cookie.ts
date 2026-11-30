import "server-only";
import { env } from "@/server/env";

/**
 * The invite token, held for an hour in an HttpOnly cookie once the invite page has opened (design check Q2 + LOW):
 * the address bar drops it at once (replaceState), it never travels in a returnTo, and the enrolment endpoints
 * read it from here (C-07: no enrolment without an open invite). Same attributes as the session cookie.
 */
export const INVITE_COOKIE_MAX_AGE_SEC = 60 * 60;

export function inviteCookie(): {
  name: string;
  options: { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number };
} {
  const https = new URL(env().APP_URL).protocol === "https:";
  return {
    name: https ? "__Host-moz-invite" : "moz-invite",
    options: {
      httpOnly: true,
      secure: https,
      sameSite: "lax",
      path: "/",
      maxAge: INVITE_COOKIE_MAX_AGE_SEC,
    },
  };
}

/** The held token from a Cookie header, or null. */
export function inviteTokenFromCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const name = inviteCookie().name;
  for (const part of cookieHeader.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}
