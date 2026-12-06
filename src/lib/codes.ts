import { randomInt } from "node:crypto";

import { CODE_ALPHABET, MEMBER_ID_LENGTH, SHOP_CODE_LENGTH } from "./code-format";
import type { MemberId, ShopCode } from "./brand";

export {
  CODE_ALPHABET,
  MEMBER_ID_LENGTH,
  SHOP_CODE_LENGTH,
  formatCode,
  formatMemberId,
  normaliseCode,
  normaliseMemberId,
  normaliseShopCode,
} from "./code-format";

/** Public short codes (shop codes, member IDs, claim/redeem codes) — ARCHITECTURE §3, ENGINEERING §7. */
const MAX_ATTEMPTS = 5;

export class CodeCollisionError extends Error {
  constructor(readonly attempts: number) {
    super(`Could not generate a unique code after ${attempts} attempts`);
    this.name = "CodeCollisionError";
  }
}

/** Crypto-random code of `length` characters (uniform: randomInt avoids modulo bias). */
export function generateCode(length: number): string {
  if (!Number.isInteger(length) || length < 4 || length > 32)
    throw new RangeError("code length must be an integer between 4 and 32");
  let out = "";
  for (let i = 0; i < length; i++) out += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length));
  return out;
}

/** A fresh shop code; insert it through `withUniqueCode` (the unique index decides). */
export const generateShopCode = (): ShopCode => generateCode(SHOP_CODE_LENGTH) as ShopCode;

/** A fresh member ID (the unique index decides). */
export const generateMemberId = (): MemberId => generateCode(MEMBER_ID_LENGTH) as MemberId;

function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown): unknown =>
    typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  if (code(err) === "23505") return true;
  const cause =
    typeof err === "object" && err !== null ? (err as { cause?: unknown }).cause : undefined;
  return code(cause) === "23505";
}

/**
 * Runs `insert(code)` with fresh codes until it succeeds, retrying only on unique violations (23505),
 * at most 5 times. The DB unique constraint is the source of truth, not a read-before-write.
 */
export async function withUniqueCode<T, C extends string>(
  insert: (code: C) => Promise<T>,
  /** `generateShopCode`, `generateMemberId`, …; tests pass a sequence to force collisions. */
  generate: () => C,
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await insert(generate());
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new CodeCollisionError(MAX_ATTEMPTS);
}
