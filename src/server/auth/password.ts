import "server-only";
import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id with OWASP-recommended parameters (19 MiB, t=2, p=1). SECURITY.md §2. Every parameter is set, never left to
 * the library (§14; inventory in DECISIONS C-231); the salt is the library's random 16 bytes per hash.
 */
export const ARGON2_OPTIONS = {
  algorithm: 2 /* Argon2id */,
  version: 1 /* 0x13, printed as v=19 */,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON2_OPTIONS);

export const verifyPassword = async ({
  hash: stored,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> => {
  try {
    return await verify(stored, password);
  } catch {
    return false; // malformed hash → treat as mismatch, never throw details
  }
};
