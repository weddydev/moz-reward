import "server-only";
import { hkdfSync } from "node:crypto";
import { env } from "@/server/env";

/**
 * One key per purpose for keyed hashes of personal data and signed tokens (SECURITY §7, L10), derived with HKDF-SHA256 from
 * BLIND_INDEX_KEY. AUTH_SECRET is Better Auth's alone: rotating it never changes stored hashes, and a hash
 * made for one purpose can't be replayed as another. The phone blind index (P1-04) uses `purposeKey("blind-index")`,
 * never the master key itself (SECURITY §7, DECISIONS 10 Nov). `demo-seed` (P0-16) is the root the demo accounts'
 * passwords and TOTP secrets are derived from; the seed never runs in production. `weekly-unsubscribe` signs the
 * weekly owner email's one-click unsubscribe token (unsubscribe-token.ts), a MAC rather than a stored hash.
 * `device-fp` and `device-ip` key the fraud rules' device signals (P4-08, C-102; auth/device-signal.ts): the header
 * fingerprint (only while FRAUD_DEVICE_FINGERPRINT is on) and the client IP. They are never `ip-hash` (the audit log's),
 * so a device signal can't be joined to an audit row by its hash (design check M2). No new secret.
 * `shop-move-list` keys the moved people's fingerprints on staging's host (TEMPORARY, T-34; shop-move/moved-list.ts).
 * A new purpose also needs its line in `ROTATION` (key-rotation.ts): what a new BLIND_INDEX_KEY does to it.
 */
export const PURPOSES = [
  "email-key",
  "ip-hash",
  "blind-index",
  "demo-seed",
  "redeem-code",
  "weekly-unsubscribe",
  "device-fp",
  "device-ip",
  "shop-move-list",
] as const;
export type Purpose = (typeof PURPOSES)[number];

const SALT = "moz-rewards/v1";

export function derivePurposeKey(masterBase64: string, purpose: Purpose): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(masterBase64, "base64"), SALT, purpose, 32));
}

const cache = new Map<Purpose, Buffer>();
let testMaster: string | undefined;

/** Tests only: derive every purpose key from `master` (rotation tests); `undefined` goes back to the env's. */
export function setLookupMasterKeyForTests(master: string | undefined): void {
  if (["staging", "production"].includes(env().APP_ENV)) throw new Error("tests only");
  testMaster = master;
  cache.clear();
}

/** The process's key for `purpose` (derived once). */
export function purposeKey(purpose: Purpose): Buffer {
  let key = cache.get(purpose);
  if (!key) {
    key = derivePurposeKey(testMaster ?? env().BLIND_INDEX_KEY, purpose);
    cache.set(purpose, key);
  }
  return key;
}
