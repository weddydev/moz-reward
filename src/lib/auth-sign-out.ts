/**
 * Ending the session from the browser (P0-12 sign-out; P5-08 step D). The plain Better Auth client, without the
 * passkey, 2FA and magic-link plugins `@/lib/auth-client` carries, imported only when the button is pressed: `/me`
 * and the other pages with a sign-out button ship no auth client code. The plain client still tells this browser's
 * other tabs the session ended (Better Auth's broadcast on `/sign-out`).
 *
 * True only when the server answered that the session ended; false on an error answer or when the client's code
 * can't be fetched (offline), so the caller keeps this phone's data (security review M1, P1-C close).
 */
export async function endSession(): Promise<boolean> {
  try {
    const { createAuthClient } = await import("better-auth/client");
    const res = await createAuthClient().signOut();
    return !res.error;
  } catch {
    return false;
  }
}
