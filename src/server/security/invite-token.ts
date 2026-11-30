import "server-only";
import { createHash, randomBytes } from "node:crypto";

/**
 * Staff invite tokens (P2-04): 32 bytes from the CSPRNG, base64url. Only the SHA-256 (base64url) is stored; a
 * 256-bit random token needs no key or slow hash, and the lookup by hash is an index equality (no compare on
 * secret material in the app). The raw token is never logged, stored or queued.
 */
export function newInviteToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: inviteTokenHash(token) };
}

export const inviteTokenHash = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("base64url");
