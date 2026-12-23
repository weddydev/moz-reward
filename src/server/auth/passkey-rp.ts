import "server-only";
import { env } from "@/server/env";
import { afterPasskeyRegistration } from "./passkey-registration";
import { afterPasskeyVerification } from "./passkey-sign-in";
import type { PasskeyOptions } from "@better-auth/passkey";

/**
 * The WebAuthn relying party, one source for the Better Auth passkey plugin (sign-in, registration) and our own
 * passkey step-up (P5-07 design check MED-8: rpID and origin are never written twice). User verification
 * (PIN/biometric) is required everywhere: a passkey counts as a second factor only with it (audit #6).
 */
export type PasskeyRp = {
  rpID: string;
  rpName: string;
  origin: string;
  userVerification: "required";
};

export function passkeyRp(): PasskeyRp {
  const appUrl = env().APP_URL;
  return {
    rpID: new URL(appUrl).hostname,
    rpName: "Moz Rewards",
    origin: appUrl,
    userVerification: "required",
  };
}

/** The Better Auth passkey plugin's options, all explicit (SECURITY §14; inventory in DECISIONS C-231). */
export function passkeyPluginOptions(): PasskeyOptions {
  const rp = passkeyRp();
  return {
    rpID: rp.rpID,
    rpName: rp.rpName,
    origin: rp.origin,
    // Counts as a second factor only with user verification (PIN/biometric), enforced on register and sign-in (audit #6).
    authenticatorSelection: { userVerification: rp.userVerification, residentKey: "preferred" },
    // A passkey is only ever added inside a session (auth.ts then also asks for the `passkey-add` step-up).
    // One credential belongs to one account: checked on the verified credential before it is stored.
    registration: { requireSession: true, afterVerification: afterPasskeyRegistration },
    // Sign-in: the counter must move (0 → 0 aside), checked and written in one statement before the session exists.
    authentication: { afterVerification: afterPasskeyVerification },
  };
}
