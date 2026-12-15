import "server-only";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import type { BreakGlassInput } from "@/lib/break-glass";
import { newId } from "@/lib/id";
import { recordBreakGlassChange } from "@/server/auth/break-glass";
import { hashPassword } from "@/server/auth/password";
import type { SystemScope } from "@/server/authz/scope";
import { accounts, adminMembers, passkeys, sessions, twoFactors, users } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { recordAudit } from "@/server/services/audit";

/**
 * P5-07 (plan docs/plans/p5-07.md row 7; Q8): the sealed break-glass owner's account, made and removed only by the
 * `break-glass` CLI (scripts/break-glass.ts, RUNBOOK "Break-glass account"). The password and TOTP secret are
 * generated on the laptop into a 0600 file (`generate`), piped over SSH to `create` on stdin (never argv, env or
 * shell history), hashed (Argon2id) and encrypted here, on the host. The CLI's system scope runs as moz_worker: the
 * seal trigger (0142) lets no web or definer role change a break-glass row.
 */

export class BreakGlassRefused extends Error {
  constructor(readonly reason: "exists" | "email_in_use") {
    super(
      reason === "exists"
        ? "a break-glass account already exists: remove it first (RUNBOOK)"
        : "that email address already has an account: use another address",
    );
    this.name = "BreakGlassRefused";
  }
}

/** Removed accounts keep their row (history) under an address nobody can receive mail at. */
const removedEmail = (userId: string): string => `break-glass-removed-${userId}@removed.invalid`;

/**
 * Creates the break-glass owner: user (email verified, 2FA on), password credential, verified TOTP (no backup codes:
 * the TOTP secret itself sits in the password manager), admin row `owner` + `break_glass`, and its audit row, in one
 * transaction. Refuses a second break-glass account or an address already in use.
 */
export async function createBreakGlassAccount(
  scope: SystemScope,
  input: BreakGlassInput,
  config: { authSecret: string },
): Promise<{ userId: string }> {
  // Hashing and encryption before the transaction (Argon2 is slow by design).
  const passwordHash = await hashPassword(input.password);
  const secret = await symmetricEncrypt({ key: config.authSecret, data: input.totpSecret });
  const backupCodes = await symmetricEncrypt({ key: config.authSecret, data: "[]" });
  const userId = newId();
  return transaction(scope, async (tx) => {
    const [existing] = await tx
      .select({ id: adminMembers.userId })
      .from(adminMembers)
      .where(eq(adminMembers.breakGlass, true))
      .limit(1);
    if (existing) throw new BreakGlassRefused("exists");
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${input.email}`)
      .limit(1);
    if (taken) throw new BreakGlassRefused("email_in_use");
    await tx.insert(users).values({
      id: userId,
      name: input.name,
      email: input.email,
      emailVerified: true,
      twoFactorEnabled: true,
    });
    await tx.insert(accounts).values({
      userId,
      providerId: "credential",
      accountId: userId,
      password: passwordHash,
    });
    await tx.insert(twoFactors).values({ userId, secret, backupCodes, verified: true });
    await tx.insert(adminMembers).values({ userId, role: "owner", breakGlass: true });
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "auth.break_glass_created",
      entity: "user",
      entityId: userId,
      meta: { source: "cli" },
    });
    await recordBreakGlassChange(scope, tx, { userId, action: "created" });
    return { userId };
  });
}

/**
 * Removes the break-glass owner (to rotate its credentials, or for good): its sessions, second factor, passkeys and
 * trusted devices, password and admin row go (each change alerts the developers, step E2 LOW-6), and its address is released; the user row stays, inert, for the audit history. Null when there is
 * none.
 */
export async function removeBreakGlassAccount(
  scope: SystemScope,
): Promise<{ userId: string } | null> {
  return transaction(scope, async (tx) => {
    const [row] = await tx
      .select({ userId: adminMembers.userId })
      .from(adminMembers)
      .where(eq(adminMembers.breakGlass, true))
      .for("update")
      .limit(1);
    if (!row) return null;
    const { userId } = row;
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    await tx.delete(twoFactors).where(eq(twoFactors.userId, userId));
    // Step E2 (E review LOW-6): nothing that could stand in for a second factor survives a rotation.
    await tx.delete(passkeys).where(eq(passkeys.userId, userId));
    await tx.execute(sql`SELECT public.break_glass_forget_devices(${userId})`);
    await tx
      .delete(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
    await tx.delete(adminMembers).where(eq(adminMembers.userId, userId));
    await tx
      .update(users)
      .set({ email: removedEmail(userId), twoFactorEnabled: false })
      .where(eq(users.id, userId));
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "auth.break_glass_removed",
      entity: "user",
      entityId: userId,
      meta: { source: "cli" },
    });
    await recordBreakGlassChange(scope, tx, { userId, action: "removed" });
    return { userId };
  });
}
