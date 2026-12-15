import { randomBytes } from "node:crypto";
import { z } from "zod";

/** P5-07 (plan row 7, Q7): the sealed break-glass owner's absolute session limit (30 min from sign-in). */
export const BREAK_GLASS_SESSION_MAX_MS = 30 * 60 * 1000;

/**
 * P5-07 step E2 (E review MED-2): the mounted account endpoints a break-glass session may not use (the other
 * credential endpoints are blocked for everyone, src/server/auth/routes.ts). Its password, second factor and address
 * change only through the break-glass CLI (remove + create); migration 0143's seal is the second wall under this
 * refusal.
 */
export const BREAK_GLASS_SEALED_PATHS: ReadonlySet<string> = new Set([
  "/change-password",
  "/two-factor/enable",
]);
export const BREAK_GLASS_SEALED_MESSAGE =
  "The break-glass account's sign-in details change only with the break-glass tool.";

/** What `generate` writes and `create` reads (one JSON object). */
export const breakGlassInputSchema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    name: z.string().trim().min(1).max(80),
    password: z.string().min(24).max(256),
    totpSecret: z
      .string()
      .min(24)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    /** Written by `generate` for the password manager's TOTP field; `create` ignores it. */
    otpauthUri: z.string().max(512).optional(),
  })
  .strict();
export type BreakGlassInput = z.infer<typeof breakGlassInputSchema>;

/** Fresh credentials for `generate` (laptop): a 43-character password and a 32-character TOTP secret. */
export function newBreakGlassSecrets(): { password: string; totpSecret: string } {
  return {
    password: randomBytes(32).toString("base64url"),
    totpSecret: randomBytes(24).toString("base64url"),
  };
}
