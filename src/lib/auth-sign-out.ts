import type * as AuthClient from "better-auth/client";

type AuthClientModule = typeof AuthClient;

/**
 * Ending the session from the browser (P0-12 sign-out; P5-08 step D). The plain Better Auth client, without the
 * passkey, 2FA and magic-link plugins `@/lib/auth-client` carries, imported only when the button is pressed: `/me`
 * and the other pages with a sign-out button ship no auth client code. The plain client still tells this browser's
 * other tabs the session ended (Better Auth's broadcast on `/sign-out`).
 *
 * True only when the server answered that the session ended; false on an error answer or no answer (offline), so
 * the caller keeps this phone's data and stays on the page (security review M1, P1-C close; P5-C close MEDIUM).
 */
export async function endSession(): Promise<boolean> {
  let createAuthClient: AuthClientModule["createAuthClient"];
  try {
    ({ createAuthClient } = await import("better-auth/client"));
  } catch {
    // The client's chunk couldn't be fetched: a tab opened before a deploy that replaced it (KI-384), or offline.
    return signOutByFetch();
  }
  try {
    const res = await createAuthClient().signOut();
    return !res.error;
  } catch {
    return false;
  }
}

/** The sign-out endpoint (Better Auth `basePath` `/api/auth`, POST only: `src/server/auth/routes.ts`). */
export const SIGN_OUT_ENDPOINT = "/api/auth/sign-out";

/**
 * The same request the client sends, by hand: a same-origin POST with the session cookie. The browser adds the
 * `Origin` header Better Auth's origin check needs; nothing is relaxed on the server for it.
 */
async function signOutByFetch(): Promise<boolean> {
  try {
    const res = await fetch(SIGN_OUT_ENDPOINT, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return res.ok;
  } catch {
    return false;
  }
}
