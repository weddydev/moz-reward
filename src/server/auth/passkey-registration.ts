import "server-only";
import { PASSKEY_ERROR_CODES } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import { PG, pgError } from "@/server/db/pg-error";
import { log } from "@/server/log";
import { passkeyOwner } from "./passkey-sign-in";
import type { PasskeyOptions } from "@better-auth/passkey";
import type { BetterAuthOptions, DBAdapter } from "better-auth";

/**
 * Our side of the passkey plugin's registration (`/passkey/verify-registration`; P5-14, SECURITY §2): one credential
 * belongs to one account. The plugin's hook between the verified registration and the row it stores.
 */
type AfterVerification = NonNullable<
  NonNullable<PasskeyOptions["registration"]>["afterVerification"]
>;

function alreadyRegistered(): APIError {
  log().warn("passkey registration refused: the credential is already registered");
  return APIError.from("BAD_REQUEST", PASSKEY_ERROR_CODES.FAILED_TO_VERIFY_REGISTRATION);
}

/**
 * Refuses a credential that is already on an account, this one's included. The id comes from the verified
 * registration, never from the request's body; the answer is the plugin's own for a registration that failed, so it
 * says nothing about the credential. Nothing is stored, so no audit row or email follows (auth.ts writes them only
 * for a stored passkey). A failed lookup refuses too (the plugin's 500).
 */
export const afterPasskeyRegistration: AfterVerification = async ({ verification }) => {
  const credentialId = verification.registrationInfo?.credential.id;
  if (credentialId !== undefined && (await passkeyOwner(credentialId)) === null) return;
  throw alreadyRegistered();
};

/**
 * Two registrations of one credential at the same moment both pass the check above; the unique index (drizzle/0177)
 * then refuses the later one. That gets the same answer, not the plugin's 500. Wraps Better Auth's database adapter.
 * The adapter object stays the same one: Better Auth finds its schema check by it, and a copy would switch that off.
 */
export function withOnePasskeyPerCredential(
  database: (options: BetterAuthOptions) => DBAdapter,
): (options: BetterAuthOptions) => DBAdapter {
  return (options) => {
    const adapter = database(options);
    const create: DBAdapter["create"] = adapter.create;
    adapter.create = async (data) => {
      try {
        return await create(data);
      } catch (err) {
        const { code, constraint } = pgError(err);
        if (code === PG.UNIQUE_VIOLATION && constraint === "passkeys_credential_id_uq")
          throw alreadyRegistered();
        throw err;
      }
    };
    return adapter;
  };
}
