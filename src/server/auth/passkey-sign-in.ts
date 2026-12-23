import "server-only";
import { APIError } from "better-auth/api";
import { and, eq, lt } from "drizzle-orm";
import { authScope } from "@/server/authz/scope";
import { passkeys } from "@/server/db/schema";
import { log } from "@/server/log";
import { poolFor } from "@/server/repos/_base";
import type { AttemptOutcome } from "./staff-login";
import type { PasskeyOptions } from "@better-auth/passkey";

/**
 * Our side of the passkey plugin's sign-in (`/passkey/verify-authentication`; P5-14, SECURITY §2 and §14). The plugin
 * checks the challenge, the signature and user verification; these add what it leaves out:
 * - the credential's owner, so failures are counted per user (`beginPasskeySignIn`);
 * - the counter as a compare-and-set, so two assertions with one counter can't both sign in;
 * - one answer for every refused passkey, whatever the reason.
 */

const IDENTITY = authScope(
  "passkey sign-in: a credential's owner and its counter, before a session exists",
);

/** The browser's longest credential id (1,023 bytes, WebAuthn §4) in base64url. */
const CREDENTIAL_ID_MAX = 1364;

/** The credential id a sign-in body names, or null when it holds none a browser could send. */
export function assertedCredentialId(body: unknown): string | null {
  const id = (body as { response?: { id?: unknown } | null } | null | undefined)?.response?.id;
  return typeof id === "string" && id.length > 0 && id.length <= CREDENTIAL_ID_MAX ? id : null;
}

/** Whose passkey this is, or null when nobody has it. */
export async function passkeyOwner(credentialId: string): Promise<string | null> {
  const [row] = await poolFor(IDENTITY)
    .select({ userId: passkeys.userId })
    .from(passkeys)
    .where(eq(passkeys.credentialID, credentialId))
    .limit(1);
  return row?.userId ?? null;
}

export const PASSKEY_SIGN_IN_PATH = "/passkey/verify-authentication";
const REFUSED_CODE = "AUTHENTICATION_FAILED";

/** The one answer to a passkey that didn't sign in: it never says which check refused it. */
export const passkeyRefused = (): APIError =>
  new APIError("UNAUTHORIZED", {
    code: REFUSED_CODE,
    message: "That passkey didn't work. Try again, or use your email and password.",
  });

/**
 * Moves the credential's counter to `newCounter` only when that is an increase (0 → 0 stays allowed: synced passkeys
 * keep 0). One UPDATE under the row's lock, so of two assertions with the same counter exactly one passes. The
 * library compares with the counter it read earlier, and its own write afterwards has no condition: a trigger keeps the
 * column's higher value then (`passkeys_counter_only_rises`, 0148).
 */
export async function advancePasskeyCounter(
  credentialId: string,
  newCounter: number,
): Promise<boolean> {
  const moved = await poolFor(IDENTITY)
    .update(passkeys)
    .set({ counter: newCounter })
    .where(
      and(
        eq(passkeys.credentialID, credentialId),
        newCounter === 0 ? eq(passkeys.counter, 0) : lt(passkeys.counter, newCounter),
      ),
    )
    .returning({ id: passkeys.id });
  return moved.length > 0;
}

type AfterVerification = NonNullable<
  NonNullable<PasskeyOptions["authentication"]>["afterVerification"]
>;

/**
 * The plugin's hook between a verified assertion and its session. A database error is ours, not the user's: 503, which
 * `passkeySignInOutcome` doesn't count (the plugin would turn any other error into a refused passkey).
 */
export const afterPasskeyVerification: AfterVerification = async ({ verification }) => {
  const { credentialID, newCounter } = verification.authenticationInfo;
  let moved: boolean;
  try {
    moved = await advancePasskeyCounter(credentialID, newCounter);
  } catch (err) {
    log().error({ err }, "passkey sign-in: the counter could not be written");
    throw new APIError(
      "SERVICE_UNAVAILABLE",
      {
        code: "UNAVAILABLE",
        message: "Sign-in is briefly unavailable. Please try again in a minute.",
      },
      { "Retry-After": "60" },
    );
  }
  if (moved) return;
  log().warn("passkey sign-in refused: the counter did not increase");
  throw passkeyRefused();
};

/**
 * How a passkey sign-in ended. The plugin answers 401 (unknown credential, bad signature) or 400
 * AUTHENTICATION_FAILED (counter, user verification, origin) for a passkey it refused; a missing or used challenge
 * (a prompt left open too long) judged nothing.
 */
export function passkeySignInOutcome(returned: unknown): AttemptOutcome {
  if (!(returned instanceof APIError)) return "succeeded";
  const code = (returned.body as { code?: unknown } | undefined)?.code;
  return returned.statusCode === 401 || (returned.statusCode === 400 && code === REFUSED_CODE)
    ? "failed"
    : "aborted";
}

/**
 * Every 400 or 401 answer to a passkey sign-in as the same `passkeyRefused()`. Done on the finished response (the
 * auth route): the library keeps the endpoint's own status whatever a hook puts in its place.
 */
export function maskPasskeyRefusal(res: Response): Response {
  if (res.status !== 400 && res.status !== 401) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  const refused = passkeyRefused();
  return Response.json(refused.body, { status: refused.statusCode, headers });
}
