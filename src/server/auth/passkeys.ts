import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { LAST_OWNER_PASSKEY_MESSAGE, PASSKEY_STEP_UP_MESSAGE } from "@/lib/passkeys";
import { authScope } from "@/server/authz/scope";
import { adminMembers, passkeys, sessions, users } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { poolFor, transaction } from "@/server/repos/_base";
import { recordAudit } from "@/server/services/audit";
import { consumeStepUp } from "./step-up";

/**
 * The signed-in user's own passkeys (P5-07 plan row 6; design check HIGH-3). Identity data, so it runs as `moz_auth`
 * (the passkey plugin's own role); the user id always comes from the session, never from input.
 * - Adding goes through the plugin's registration ceremony, which needs a `passkey-add` step-up grant (auth.ts);
 *   `recordPasskeyAdded` writes the audit row and the email when it succeeds.
 * - Removing is ours only (the plugin's delete endpoint is blocked): a `passkey-remove` grant for that passkey, used
 *   up last inside the transaction; an admin owner's last passkey is refused (lost device → the admin 2FA reset).
 * Each change writes an `auth.passkey_*` audit row and an `email:passkey-changed` outbox row in one transaction.
 */

const SCOPE = authScope("passkeys: the signed-in user's own passkeys (list, add record, remove)");

export const PASSKEY_NOT_FOUND_MESSAGE = "That passkey isn't on your account any more.";

export type OwnPasskey = {
  id: string;
  name: string | null;
  createdAt: Date | null;
  /** "multiDevice" = synced (e.g. iCloud Keychain, Google Password Manager). */
  deviceType: string;
  backedUp: boolean;
};

export async function listOwnPasskeys(userId: string): Promise<OwnPasskey[]> {
  return poolFor(SCOPE)
    .select({
      id: passkeys.id,
      name: passkeys.name,
      createdAt: passkeys.createdAt,
      deviceType: passkeys.deviceType,
      backedUp: passkeys.backedUp,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt), asc(passkeys.id));
}

/** Serialises one user's passkey changes (two removals can't both pass the last-passkey check). */
const lockUserPasskeys = (tx: Parameters<Parameters<typeof transaction>[1]>[0], userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`passkeys:${userId}`}, 0))`);

/**
 * P5-14: a two-step reset (shop team or admin team) locks the users row, then deletes the passkeys and sessions. A
 * registration's insert waits for that lock (its foreign key) and lands after the delete. So once the passkey is
 * stored, under the same lock: the session it was made in must still be there, else that passkey goes. Unknown session
 * or passkey → not kept. False = refused.
 */
export async function keepNewPasskey(input: {
  userId: string;
  passkeyId: string | null;
  sessionId: string | null;
}): Promise<boolean> {
  const { userId, passkeyId, sessionId } = input;
  return transaction(SCOPE, async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const live = sessionId
      ? await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
          .limit(1)
      : [];
    if (live.length > 0 && passkeyId) return true;
    if (passkeyId) {
      await tx.delete(passkeys).where(and(eq(passkeys.id, passkeyId), eq(passkeys.userId, userId)));
    }
    return false;
  });
}

/** P5-14: takes a just-stored passkey off again when `keepNewPasskey` couldn't be answered: it would count as a factor. */
export async function dropNewPasskey(input: { userId: string; passkeyId: string }): Promise<void> {
  await poolFor(SCOPE)
    .delete(passkeys)
    .where(and(eq(passkeys.id, input.passkeyId), eq(passkeys.userId, input.userId)));
}

/** After the plugin stored a new passkey: audit row + email, together. Best effort for the response, logged. */
export async function recordPasskeyAdded(input: {
  userId: string;
  passkeyId: string | null;
  ip: string;
}): Promise<void> {
  await transaction(SCOPE, async (tx) => {
    await recordAudit(tx, {
      actorId: input.userId,
      actorRole: "self",
      action: "auth.passkey_added",
      entity: "passkey",
      entityId: input.passkeyId,
      meta: {},
      ip: input.ip,
    });
    await writeOutbox(SCOPE, tx, "email", "passkey-changed", {
      userId: input.userId,
      change: "added",
    });
  });
}

/**
 * Removes one of the caller's passkeys after a `passkey-remove` step-up for it. Throws AppError: NOT_FOUND (not the
 * caller's, or gone), VALIDATION (an admin owner's last passkey), MFA_REQUIRED (no grant: never confirmed, used or
 * expired). The grant is used up last, so a refused removal keeps it.
 */
export async function removeOwnPasskey(input: {
  userId: string;
  sessionId: string;
  passkeyId: string;
  ip: string;
}): Promise<{ removed: true; remaining: number }> {
  const { userId, passkeyId } = input;
  const remaining = await transaction(SCOPE, async (tx) => {
    await lockUserPasskeys(tx, userId);
    const own = await tx
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(eq(passkeys.userId, userId));
    if (!own.some((p) => p.id === passkeyId)) {
      throw new AppError("NOT_FOUND", PASSKEY_NOT_FOUND_MESSAGE);
    }
    const [owner] = await tx
      .select({ id: adminMembers.userId })
      .from(adminMembers)
      .where(
        and(
          eq(adminMembers.userId, userId),
          eq(adminMembers.active, true),
          eq(adminMembers.role, "owner"),
        ),
      )
      .limit(1);
    if (owner && own.length <= 1) {
      throw new AppError("VALIDATION", LAST_OWNER_PASSKEY_MESSAGE);
    }
    await tx.delete(passkeys).where(and(eq(passkeys.id, passkeyId), eq(passkeys.userId, userId)));
    await recordAudit(tx, {
      actorId: userId,
      actorRole: "self",
      action: "auth.passkey_removed",
      entity: "passkey",
      entityId: passkeyId,
      meta: { remaining: own.length - 1 },
      ip: input.ip,
    });
    await writeOutbox(SCOPE, tx, "email", "passkey-changed", { userId, change: "removed" });
    const granted = await consumeStepUp({
      sessionId: input.sessionId,
      userId,
      passkeyTarget: `remove:${passkeyId}`,
      purpose: "passkey-remove",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", PASSKEY_STEP_UP_MESSAGE);
    return own.length - 1;
  });
  log().info({ userId, remaining }, "passkey removed");
  return { removed: true, remaining };
}
