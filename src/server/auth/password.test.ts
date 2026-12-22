import { describe, expect, it } from "vitest";
import { isMfaSessionPath, sessionIsMfaVerified } from "./mfa";
import { ARGON2_OPTIONS, hashPassword, verifyPassword } from "./password";

describe("[P0-06] password hashing", () => {
  it("uses Argon2id and verifies only the right password", async () => {
    const h = await hashPassword("a-long-enough-password");
    expect(h.startsWith("$argon2id$")).toBe(true);
    await expect(verifyPassword({ hash: h, password: "a-long-enough-password" })).resolves.toBe(
      true,
    );
    await expect(verifyPassword({ hash: h, password: "wrong-password-here" })).resolves.toBe(false);
  });
  it("[P5-14] every parameter is ours, never the library's default (C-231, SECURITY §14)", async () => {
    expect(ARGON2_OPTIONS).toEqual({
      algorithm: 2,
      version: 1,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
    // What reaches the database: v=19 (0x13), our costs, a 16-byte salt and a 32-byte hash.
    expect(await hashPassword("a-long-enough-password")).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    );
  });
  it("treats malformed hashes as a mismatch", async () => {
    await expect(verifyPassword({ hash: "not-a-hash", password: "x" })).resolves.toBe(false);
  });
});

describe("[P0-06] isMfaSessionPath", () => {
  it("marks only second-factor and passkey endpoints", () => {
    expect(isMfaSessionPath("/two-factor/verify-totp")).toBe(true);
    expect(isMfaSessionPath("/passkey/verify-authentication")).toBe(true);
    expect(isMfaSessionPath("/sign-in/email")).toBe(false);
    expect(isMfaSessionPath("/magic-link/verify")).toBe(false);
    expect(isMfaSessionPath(undefined)).toBe(false);
  });
});

describe("[P5-07] sessionIsMfaVerified", () => {
  it("[P5-07] a code counts only with no session yet (enrolment inside a password session never does)", () => {
    expect(sessionIsMfaVerified("/two-factor/verify-totp", false)).toBe(true);
    expect(sessionIsMfaVerified("/two-factor/verify-totp", true)).toBe(false);
    expect(sessionIsMfaVerified("/two-factor/verify-backup-code", true)).toBe(false);
  });
  it("[P5-07] C-16: a passkey sign-in counts over an existing (stale) session too", () => {
    expect(sessionIsMfaVerified("/passkey/verify-authentication", false)).toBe(true);
    expect(sessionIsMfaVerified("/passkey/verify-authentication", true)).toBe(true);
  });
  it("[P5-07] a password or email link never counts", () => {
    expect(sessionIsMfaVerified("/sign-in/email", false)).toBe(false);
    expect(sessionIsMfaVerified("/magic-link/verify", false)).toBe(false);
    expect(sessionIsMfaVerified(undefined, false)).toBe(false);
  });
});
