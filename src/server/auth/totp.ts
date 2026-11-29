import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * RFC 6238 TOTP checks with the auth library's two-factor defaults (HMAC-SHA1, 6 digits, 30 s steps, one step
 * either side): pure functions, used by the step-up verifier (step-up.ts). A contract test pins that codes the
 * library accepts pass here too.
 */
export const TOTP_PERIOD_SEC = 30;
export const TOTP_DIGITS = 6;
/** Time steps accepted either side of now (the library's verify window). */
export const TOTP_WINDOW = 1;
const CODE = /^\d{6}$/;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 (no padding needed), for secrets imported as `base32:<secret>`. */
export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = BASE32.indexOf(ch);
    if (i < 0) throw new Error("base32: invalid character");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP over the key bytes (SHA-1, 6 digits): what the library's `createOTP` computes. */
export function hotp(key: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(msg).digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/**
 * The time step `code` matches within the window around `nowMs`, or null. Every step in the window is compared
 * (constant time each), so timing never says which one matched.
 */
export function matchTotpStep(key: Buffer, code: string, nowMs: number): number | null {
  if (!CODE.test(code)) return null;
  const current = Math.floor(nowMs / 1000 / TOTP_PERIOD_SEC);
  const given = Buffer.from(code, "utf8");
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
    const expected = Buffer.from(hotp(key, step), "utf8");
    if (timingSafeEqual(given, expected) && matched === null) matched = step;
  }
  return matched;
}
