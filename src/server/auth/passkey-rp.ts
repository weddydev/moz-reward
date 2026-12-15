import "server-only";
import { env } from "@/server/env";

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
