import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { purposeKey } from "./keys";

/**
 * The weekly owner email's one-click unsubscribe token (plan `docs/plans/weekly-unsubscribe.md` §1; RFC 8058):
 * `v1.<shopId>.<userId>.<iat>.<mac>`, mac = HMAC-SHA256 (base64url, all 32 bytes) over
 * `weekly-unsubscribe|v1|<shopId>|<userId>|<iat>` with `purposeKey("weekly-unsubscribe")`. Not stored: valid for 60
 * days from its mint (each mail mints a fresh one at send time), and rotating BLIND_INDEX_KEY voids every token
 * (DECISIONS 7 Dec "weekly email one-click unsubscribe"). The ids in clear are server-generated UUIDs, never user
 * input (SECURITY §4). Never log a token or the user id (shop id only).
 *
 * `issuedAtSec` (the mint time) lets the unsubscribe refuse a token minted before the owner last turned the email back
 * on (`shops.weekly_email_enabled_at`, P3-14).
 *
 * `VerifiedUnsubscribe` is obtainable only from `verifyUnsubscribeToken` (ESLint bans casting to it), and only
 * `ownerScopeForUnsubscribe` turns it into a scope.
 */
declare const verifiedBrand: unique symbol;
export type VerifiedUnsubscribe = Readonly<{
  shopId: string;
  userId: string;
  issuedAtSec: number;
}> & {
  readonly [verifiedBrand]: "weekly-unsubscribe";
};

export const UNSUBSCRIBE_TOKEN_TTL_SEC = 60 * 24 * 3600;
/** Clock skew allowed between the minting worker and the verifying web process (or the database clock). */
export const UNSUBSCRIBE_CLOCK_SKEW_SEC = 5 * 60;
const FUTURE_SKEW_SEC = UNSUBSCRIBE_CLOCK_SKEW_SEC;

const UUID_SRC = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID = new RegExp(`^${UUID_SRC}$`, "i");
/** The whole token; also the charset the List-Unsubscribe header value is checked against. */
export const UNSUBSCRIBE_TOKEN_SHAPE = new RegExp(
  `^v1\\.(${UUID_SRC})\\.(${UUID_SRC})\\.([1-9][0-9]{8,10})\\.([A-Za-z0-9_-]{43})$`,
);
/** Longest possible token (2 UUIDs, an 11-digit iat, 43-char mac, 4 dots, "v1"). */
const MAX_LENGTH = 2 + 36 * 2 + 11 + 43 + 4;

const macOf = (key: Buffer, shopId: string, userId: string, iat: string): Buffer =>
  createHmac("sha256", key).update(`weekly-unsubscribe|v1|${shopId}|${userId}|${iat}`).digest();

/** A fresh token for one owner of one shop, minted when the mail is sent. */
export function mintUnsubscribeToken(
  v: { shopId: string; userId: string },
  now: Date = new Date(),
  key: Buffer = purposeKey("weekly-unsubscribe"),
): string {
  if (!UUID.test(v.shopId) || !UUID.test(v.userId)) {
    throw new Error("unsubscribe token: shop and user ids must be UUIDs");
  }
  const shopId = v.shopId.toLowerCase();
  const userId = v.userId.toLowerCase();
  const iat = String(Math.floor(now.getTime() / 1000));
  return `v1.${shopId}.${userId}.${iat}.${macOf(key, shopId, userId, iat).toString("base64url")}`;
}

/** The shop and owner a token names, or null when it is malformed, forged, expired or from the future. No I/O. */
export function verifyUnsubscribeToken(
  token: unknown,
  now: Date = new Date(),
  key: Buffer = purposeKey("weekly-unsubscribe"),
): VerifiedUnsubscribe | null {
  if (typeof token !== "string" || token.length > MAX_LENGTH) return null;
  const m = UNSUBSCRIBE_TOKEN_SHAPE.exec(token);
  if (!m) return null;
  const [, shopId = "", userId = "", iat = "", mac = ""] = m;
  // Minted in lower case; an upper-case id would be a different MAC input, so it can only be forged.
  if (shopId !== shopId.toLowerCase() || userId !== userId.toLowerCase()) return null;
  const given = Buffer.from(mac, "base64url");
  const expected = macOf(key, shopId, userId, iat);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  // base64url decoding is lenient: re-encode so only the canonical spelling of the mac verifies.
  if (given.toString("base64url") !== mac) return null;
  const nowSec = Math.floor(now.getTime() / 1000);
  const issued = Number(iat);
  if (issued > nowSec + FUTURE_SKEW_SEC || nowSec - issued > UNSUBSCRIBE_TOKEN_TTL_SEC) return null;
  return Object.freeze({ shopId, userId, issuedAtSec: issued }) as VerifiedUnsubscribe;
}
