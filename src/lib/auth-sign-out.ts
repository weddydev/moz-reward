import type * as AuthClient from "better-auth/client";

type AuthClientModule = typeof AuthClient;

/**
 * Ending the session from the browser (P0-12 sign-out; P5-08 step D). The plain Better Auth client, without the
 * passkey, 2FA and magic-link plugins `@/lib/auth-client` carries, imported only when the button is pressed: `/me`
 * and the other pages with a sign-out button ship no auth client code. The plain client also tells this browser's
 * other tabs the session ended (Better Auth's broadcast on `/sign-out`). The fallback below skips that signal: the
 * other tabs stay on screen until their next request, which the server refuses.
 *
 * `ended` only when the server said so (`success: true`); on any other answer the caller keeps this phone's data and
 * stays on the page (security review M1, P1-C close; P5-C close MEDIUM).
 */
export async function endSession(): Promise<SignOutResult> {
  let createAuthClient: AuthClientModule["createAuthClient"];
  try {
    ({ createAuthClient } = await import("better-auth/client"));
  } catch (err) {
    // The client's chunk couldn't be fetched: a tab opened before a deploy that replaced it (KI-384), or offline.
    // Online it is worth knowing about (the browser Sentry's global handler picks it up); offline it is expected.
    if (navigator.onLine && typeof globalThis.reportError === "function")
      globalThis.reportError(err);
    return signOutByFetch();
  }
  try {
    const { data, error } = await createAuthClient().signOut();
    // An error without an HTTP status never got an answer.
    if (error) return error.status > 0 ? "refused" : "unreachable";
    return saysEnded(data) ? "ended" : "refused";
  } catch {
    return "unreachable";
  }
}

/**
 * `refused`: the server answered, but not that the session ended (429, 5xx, a page instead of the JSON).
 * `unreachable`: no answer (offline, server down, a redirect the fallback won't follow).
 */
export type SignOutResult = "ended" | "refused" | "unreachable";

function saysEnded(body: unknown): boolean {
  return typeof body === "object" && body !== null && "success" in body && body.success === true;
}

/** The sign-out endpoint (Better Auth `basePath` `/api/auth`, POST only: `src/server/auth/routes.ts`). */
export const SIGN_OUT_ENDPOINT = "/api/auth/sign-out";

/**
 * The same request the client sends, by hand: a same-origin POST with the session cookie. The browser adds the
 * `Origin` header Better Auth's origin check needs; nothing is relaxed on the server for it. A redirect is an error:
 * the page it leads to would answer 200 without ending anything.
 */
async function signOutByFetch(): Promise<SignOutResult> {
  let res: Response;
  try {
    res = await fetch(SIGN_OUT_ENDPOINT, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } catch {
    return "unreachable";
  }
  if (!res.ok) return "refused";
  const body: unknown = await res.json().catch(() => null);
  return saysEnded(body) ? "ended" : "refused";
}
