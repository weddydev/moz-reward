import { createHmac } from "node:crypto";

/**
 * RFC 6238 helpers over a Better Auth TOTP secret (its UTF-8 bytes are the HMAC key). Pure, no I/O: the demo seed
 * (P0-16) and the break-glass CLI (P5-07) share them.
 */
const TOTP_PERIOD_MS = 30_000;

/** RFC 6238 code (SHA-1, 6 digits, 30 s) over the secret's UTF-8 bytes: what Better Auth's verify-totp checks. */
export function totpCode(secret: string, at: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / TOTP_PERIOD_MS)));
  const mac = createHmac("sha1", Buffer.from(secret, "utf8")).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes: Buffer): string {
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i < bits.length; i += 5) {
    out += BASE32.charAt(parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2));
  }
  return out;
}

/** The secret as an authenticator app wants it typed in (base32). */
export const totpSetupKey = (secret: string): string => base32(Buffer.from(secret, "utf8"));

/** `otpauth://` URI for an authenticator app (QR code or paste). */
export function totpUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Moz Rewards:${email}`);
  const params = new URLSearchParams({
    secret: totpSetupKey(secret),
    issuer: "Moz Rewards",
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
