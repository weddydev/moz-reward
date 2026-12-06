import type { MemberId, ShopCode } from "./brand";

/**
 * The alphabet, lengths, normalisers and display formats of the public short codes (ARCHITECTURE §3), kept apart
 * from `codes.ts` (which generates codes with `node:crypto`) so client components can use them: a client import of
 * `codes.ts` ships the browser's `crypto` polyfill (~100 KB gzip; the dashboard's ConfirmCodeForm, P2-16).
 * `codes.ts` re-exports all of them.
 */

/** Crockford base32 without the confusable 0, O, 1, I, L (and U): 30 characters. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Shop codes (PRODUCT §3) and member IDs are 6 characters. */
export const SHOP_CODE_LENGTH = 6;
export const MEMBER_ID_LENGTH = 6;

/** Display format: groups of `group` characters joined by `separator` ("K7Q42MXA", 4 → "K7Q4-2MXA"). */
export function formatCode(code: string, opts: { group: number; separator?: string }): string {
  if (!Number.isInteger(opts.group) || opts.group < 1)
    throw new RangeError("group must be a positive integer");
  const parts: string[] = [];
  for (let i = 0; i < code.length; i += opts.group) parts.push(code.slice(i, i + opts.group));
  return parts.join(opts.separator ?? "-");
}

/** "K7Q42M" → "K7Q-42M" (display only; stored without the dash). */
export function formatMemberId(code: MemberId): string {
  return formatCode(code, { group: 3 });
}

const MAX_LOOKUP_INPUT = 64;

/**
 * A typed or scanned code as stored (upper case, no spaces or dashes), or null when it can't be one: wrong
 * length, or a character the generator never emits (0, O, 1, I, L, U …). A mistyped confusable is therefore
 * simply "not found", and callers skip the database for anything that returns null.
 */
export function normaliseCode(input: string, length: number): string | null {
  if (input.length > MAX_LOOKUP_INPUT) return null;
  const code = input.trim().replace(/[\s-]/g, "").toUpperCase();
  if (code.length !== length) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** A typed, scanned or routed shop code as stored, or null (see `normaliseCode`). */
export const normaliseShopCode = (input: string): ShopCode | null =>
  normaliseCode(input, SHOP_CODE_LENGTH) as ShopCode | null;

/** A typed or scanned member ID as stored, or null (see `normaliseCode`). */
export const normaliseMemberId = (input: string): MemberId | null =>
  normaliseCode(input, MEMBER_ID_LENGTH) as MemberId | null;
