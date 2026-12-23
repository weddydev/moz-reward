import "server-only";
import { PASSKEY_ERROR_CODES } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import { log } from "@/server/log";
import { passkeyOwner } from "./passkey-sign-in";
import type { PasskeyOptions } from "@better-auth/passkey";

/**
 * Our side of the passkey plugin's registration (`/passkey/verify-registration`; P5-14, SECURITY §2): one credential
 * belongs to one account. The plugin's hook between the verified registration and the row it stores.
 */
type AfterVerification = NonNullable<
  NonNullable<PasskeyOptions["registration"]>["afterVerification"]
>;

/**
 * Refuses a credential that is already on an account, this one's included. The id comes from the verified
 * registration, never from the request's body; the answer is the plugin's own for a registration that failed, so it
 * says nothing about the credential. Nothing is stored, so no audit row or email follows (auth.ts writes them only
 * for a stored passkey). A failed lookup refuses too (the plugin's 500).
 */
export const afterPasskeyRegistration: AfterVerification = async ({ verification }) => {
  const credentialId = verification.registrationInfo?.credential.id;
  if (credentialId !== undefined && (await passkeyOwner(credentialId)) === null) return;
  log().warn("passkey registration refused: the credential is already registered");
  throw APIError.from("BAD_REQUEST", PASSKEY_ERROR_CODES.FAILED_TO_VERIFY_REGISTRATION);
};
