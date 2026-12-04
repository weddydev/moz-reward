import "server-only";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { AuthScope, ShopScope, SystemScope, ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  accounts,
  adminMembers,
  sessions,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { audit } from "@/server/services/audit";
import { poolFor, withScope } from "./_base";

/**
 * Staff management (P2-04; design check 30 Nov in the P2-04 brief). The owner's side runs in the shop scope (RLS:
 * owners only read and write invites and change team rows, 0042); the team list comes from `shop_team()`. The
 * invitee's side has no shop scope: it calls the moz_invite definers as moz_auth. The worker sweeps credentials
 * that ended invites left behind.
 */

export type ShopRole = "owner" | "staff";

export type TeamMember = {
  staffId: string;
  userId: string;
  name: string;
  email: string;
  role: ShopRole;
  active: boolean;
  perAwardLimit: number | null;
  canRevealPhone: boolean;
  /** P3-04: may create, edit and end the shop's offers (owners always may). */
  canManageOffers: boolean;
  joinedAt: Date;
};

export type InviteRecord = {
  id: string;
  email: string;
  role: ShopRole;
  perAwardLimit: number | null;
  canRevealPhone: boolean;
  expiresAt: Date;
  sendCount: number;
  createdAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
};

const INVITE = {
  id: staffInvites.id,
  email: staffInvites.email,
  role: staffInvites.role,
  perAwardLimit: staffInvites.perAwardLimit,
  canRevealPhone: staffInvites.canRevealPhone,
  expiresAt: staffInvites.expiresAt,
  sendCount: staffInvites.sendCount,
  createdAt: staffInvites.createdAt,
  acceptedAt: staffInvites.acceptedAt,
  revokedAt: staffInvites.revokedAt,
};

const SEVEN_DAYS = sql`now() + interval '7 days'`;

// ── Owner side (shop scope) ─────────────────────────────────────────────────────────────────────────────────

export async function readTeam(scope: ShopReadScope, tx?: Transaction): Promise<TeamMember[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        staff_id: string;
        user_id: string;
        name: string;
        email: string;
        role: ShopRole;
        active: boolean;
        per_award_limit: number | null;
        can_reveal_phone: boolean;
        can_manage_offers: boolean;
        joined_at: Date | string;
      }>(sql`SELECT * FROM shop_team()`),
    tx,
  );
  return [...rows].map((r) => ({
    staffId: r.staff_id,
    userId: r.user_id,
    name: r.name,
    email: r.email,
    role: r.role,
    active: r.active,
    perAwardLimit: r.per_award_limit,
    canRevealPhone: r.can_reveal_phone,
    canManageOffers: r.can_manage_offers,
    joinedAt: new Date(r.joined_at),
  }));
}

/** The shop's invites still open (not accepted or revoked), newest first, expired ones included. */
export async function readOpenInvites(
  scope: ShopReadScope,
  tx?: Transaction,
): Promise<InviteRecord[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select(INVITE)
        .from(staffInvites)
        .where(
          and(
            eq(staffInvites.shopId, scope.shopId),
            isNull(staffInvites.acceptedAt),
            isNull(staffInvites.revokedAt),
          ),
        )
        .orderBy(desc(staffInvites.createdAt))
        .limit(200),
    tx,
  );
}

export async function readInvite(
  scope: ShopScope,
  inviteId: string,
  tx?: Transaction,
): Promise<InviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(INVITE)
        .from(staffInvites)
        .where(and(eq(staffInvites.shopId, scope.shopId), eq(staffInvites.id, inviteId)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** The open invite for an address in this shop (expired or not), locked for the caller's transaction. */
export async function lockOpenInviteFor(
  scope: ShopScope,
  email: string,
  tx: Transaction,
): Promise<InviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(INVITE)
        .from(staffInvites)
        .where(
          and(
            eq(staffInvites.shopId, scope.shopId),
            eq(staffInvites.email, email),
            isNull(staffInvites.acceptedAt),
            isNull(staffInvites.revokedAt),
          ),
        )
        .for("update")
        .limit(1),
    tx,
  );
  return row ?? null;
}

export async function insertInvite(
  scope: ShopScope,
  input: {
    id: string;
    email: string;
    role: ShopRole;
    perAwardLimit: number | null;
    canRevealPhone: boolean;
    tokenHash: string;
  },
  tx: Transaction,
): Promise<InviteRecord> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(staffInvites)
        .values({
          ...input,
          shopId: scope.shopId,
          invitedBy: scope.userId,
          expiresAt: SEVEN_DAYS,
        })
        .returning(INVITE),
    tx,
  );
  if (!row) throw new Error("insertInvite: no row");
  return row;
}

/** New token, the 7 days again (the old link stops working in the same UPDATE). Null = not open any more. */
export async function rotateInviteToken(
  scope: ShopScope,
  inviteId: string,
  tokenHash: string,
  tx: Transaction,
): Promise<InviteRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(staffInvites)
        .set({
          tokenHash,
          expiresAt: SEVEN_DAYS,
          sendCount: sql`${staffInvites.sendCount} + 1`,
          enrolledUserId: null,
          enrolledSessionId: null,
          enrolledAt: null,
        })
        .where(
          and(
            eq(staffInvites.shopId, scope.shopId),
            eq(staffInvites.id, inviteId),
            isNull(staffInvites.acceptedAt),
            isNull(staffInvites.revokedAt),
          ),
        )
        .returning(INVITE),
    tx,
  );
  return row ?? null;
}

export async function revokeInviteRow(
  scope: ShopScope,
  inviteId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(staffInvites)
        .set({ revokedAt: sql`now()`, revokedBy: scope.userId })
        .where(
          and(
            eq(staffInvites.shopId, scope.shopId),
            eq(staffInvites.id, inviteId),
            isNull(staffInvites.acceptedAt),
            isNull(staffInvites.revokedAt),
          ),
        )
        .returning({ id: staffInvites.id }),
    tx,
  );
  return rows.length > 0;
}

/** Team rows of this shop for an address (any state); the address is compared lower-cased. */
export async function teamMemberByEmail(
  scope: ShopScope,
  email: string,
  tx?: Transaction,
): Promise<TeamMember | null> {
  const team = await readTeam(scope, tx);
  return team.find((m) => m.email === email) ?? null;
}

export type LockedMember = {
  id: string;
  userId: string;
  role: ShopRole;
  active: boolean;
  perAwardLimit: number | null;
  canRevealPhone: boolean;
  canManageOffers: boolean;
};

const LOCKED = {
  id: shopStaff.id,
  userId: shopStaff.userId,
  role: shopStaff.role,
  active: shopStaff.active,
  perAwardLimit: shopStaff.perAwardLimit,
  canRevealPhone: shopStaff.canRevealPhone,
  canManageOffers: shopStaff.canManageOffers,
};

/** One row of this shop's team, locked for the caller's transaction. */
export async function lockTeamMember(
  scope: ShopScope,
  staffId: string,
  tx: Transaction,
): Promise<LockedMember | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(LOCKED)
        .from(shopStaff)
        .where(and(eq(shopStaff.shopId, scope.shopId), eq(shopStaff.id, staffId)))
        .for("update")
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** The team row of `userId` in this shop, locked. */
export async function lockTeamMemberByUser(
  scope: ShopScope,
  userId: string,
  tx: Transaction,
): Promise<LockedMember | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(LOCKED)
        .from(shopStaff)
        .where(and(eq(shopStaff.shopId, scope.shopId), eq(shopStaff.userId, userId)))
        .for("update")
        .limit(1),
    tx,
  );
  return row ?? null;
}

export async function updateTeamMember(
  scope: ShopScope,
  staffId: string,
  set: Partial<{
    role: ShopRole;
    active: boolean;
    perAwardLimit: number | null;
    canRevealPhone: boolean;
    canManageOffers: boolean;
  }>,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(shopStaff)
        .set(set)
        .where(and(eq(shopStaff.shopId, scope.shopId), eq(shopStaff.id, staffId)))
        .returning({ id: shopStaff.id }),
    tx,
  );
  return rows.length > 0;
}

/** The shop's name and the caller's display name, for the invite email. */
export async function readInviteSender(
  scope: ShopScope,
  tx?: Transaction,
): Promise<{ shopName: string; inviterName: string }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ shop_name: string; inviter_name: string | null }>(
        sql`SELECT s.name AS shop_name, (SELECT u.name FROM users u WHERE u.id = app_user_id()) AS inviter_name
              FROM shops s WHERE s.id = ${scope.shopId}`,
      ),
    tx,
  );
  const row = [...rows][0];
  if (!row) throw new Error("readInviteSender: shop not visible");
  return { shopName: row.shop_name, inviterName: row.inviter_name?.trim() || "The owner" };
}

// ── Invitee side (auth scope; moz_invite definers) ─────────────────────────────────────────────────────────

export type InviteStatus = "open" | "expired" | "revoked" | "accepted" | "shop_closed" | "unknown";

export type InvitePreview = {
  status: InviteStatus;
  inviteId: string | null;
  shopName: string | null;
  role: ShopRole | null;
  email: string | null;
  expiresAt: Date | null;
};

export async function previewInvite(scope: AuthScope, tokenHash: string): Promise<InvitePreview> {
  const rows = await poolFor(scope).execute<{
    status: InviteStatus;
    invite_id: string | null;
    shop_name: string | null;
    role: ShopRole | null;
    email: string | null;
    expires_at: Date | string | null;
  }>(sql`SELECT * FROM staff_invite_preview(${tokenHash})`);
  const r = [...rows][0];
  if (!r) throw new Error("previewInvite: no row");
  return {
    status: r.status,
    inviteId: r.invite_id,
    shopName: r.shop_name,
    role: r.role,
    email: r.email,
    expiresAt: r.expires_at === null ? null : new Date(r.expires_at),
  };
}

export async function markInviteCredential(
  scope: AuthScope,
  tokenHash: string,
  userId: string,
): Promise<boolean> {
  const rows = await poolFor(scope).execute<{ ok: boolean }>(
    sql`SELECT staff_invite_mark_credential(${tokenHash}, ${userId}::uuid) AS ok`,
  );
  return [...rows][0]?.ok === true;
}

export async function markInviteEnrolled(
  scope: AuthScope,
  tokenHash: string,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const rows = await poolFor(scope).execute<{ ok: boolean }>(
    sql`SELECT staff_invite_mark_enrolled(${tokenHash}, ${userId}::uuid, ${sessionId}::uuid) AS ok`,
  );
  return [...rows][0]?.ok === true;
}

export type AcceptStatus =
  | "accepted"
  | "accepted_before"
  | "already_member"
  | "revoked"
  | "expired"
  | "shop_closed"
  | "wrong_account"
  | "no_totp"
  | "needs_sign_in"
  | "unknown";

export async function acceptInviteRow(
  scope: AuthScope,
  input: { tokenHash: string; userId: string; sessionId: string; mfa: boolean; staffId: string },
  tx: Transaction,
): Promise<{
  status: AcceptStatus;
  shopId: string | null;
  inviteId: string | null;
  role: ShopRole | null;
}> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        status: AcceptStatus;
        shop_id: string | null;
        invite_id: string | null;
        role: ShopRole | null;
      }>(
        sql`SELECT * FROM staff_invite_accept(${input.tokenHash}, ${input.userId}::uuid, ${input.sessionId}::uuid, ${input.mfa}, ${input.staffId}::uuid)`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("acceptInviteRow: no row");
  return { status: r.status, shopId: r.shop_id, inviteId: r.invite_id, role: r.role };
}

/** What the invite page needs to know about the account behind an address. */
export async function accountForEmail(
  scope: AuthScope,
  email: string,
): Promise<{ userId: string; hasPassword: boolean; isAdmin: boolean } | null> {
  const [user] = await poolFor(scope)
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (!user) return null;
  const [credential, admin] = await Promise.all([
    poolFor(scope)
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, user.id), eq(accounts.providerId, "credential")))
      .limit(1),
    poolFor(scope)
      .select({ id: adminMembers.userId })
      .from(adminMembers)
      .where(eq(adminMembers.userId, user.id))
      .limit(1),
  ]);
  return { userId: user.id, hasPassword: credential.length > 0, isAdmin: admin.length > 0 };
}

/** Whether the address has an open, unexpired invite at any shop (the staging seed check exempts these). */
export async function hasOpenInvite(scope: SystemScope, email: string): Promise<boolean> {
  const [row] = await poolFor(scope)
    .select({ id: staffInvites.id })
    .from(staffInvites)
    .where(
      and(
        eq(staffInvites.email, email.toLowerCase()),
        isNull(staffInvites.acceptedAt),
        isNull(staffInvites.revokedAt),
        sql`now() < ${staffInvites.expiresAt}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

// ── Worker: credentials an unaccepted invite left behind (design check MEDIUM 4) ────────────────────────────

export type SweepCandidate = { inviteId: string; userId: string };

/** Ended invites (revoked, or expired) that gave a password and haven't been looked at yet. */
export async function readSweepCandidates(
  scope: SystemScope,
  limit: number,
): Promise<SweepCandidate[]> {
  const rows = await poolFor(scope)
    .select({ inviteId: staffInvites.id, userId: staffInvites.credentialUserId })
    .from(staffInvites)
    .where(
      and(
        sql`${staffInvites.credentialUserId} IS NOT NULL`,
        isNull(staffInvites.acceptedAt),
        isNull(staffInvites.sweptAt),
        or(sql`${staffInvites.revokedAt} IS NOT NULL`, lt(staffInvites.expiresAt, sql`now()`)),
      ),
    )
    .orderBy(staffInvites.expiresAt)
    .limit(limit);
  return rows.flatMap((r) => (r.userId ? [{ inviteId: r.inviteId, userId: r.userId }] : []));
}

/**
 * Takes the password, authenticator and passkeys back from `userId` when nothing still needs them: no team row at
 * any shop, no admin row, no other open invite. Marks the invite swept either way. Returns whether it removed.
 */
export async function sweepInviteCredential(
  scope: SystemScope,
  c: SweepCandidate,
): Promise<boolean> {
  return poolFor(scope).transaction(async (tx) => {
    // Lock the user's invites so a concurrent accept can't slip in between the check and the delete.
    await tx.execute(
      sql`SELECT id FROM staff_invites WHERE credential_user_id = ${c.userId} FOR UPDATE`,
    );
    const [needed] = await tx.execute<{ needed: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM shop_staff WHERE user_id = ${c.userId})
          OR EXISTS (SELECT 1 FROM admin_members WHERE user_id = ${c.userId})
          OR EXISTS (SELECT 1 FROM staff_invites i JOIN users u ON lower(u.email) = i.email
                      WHERE u.id = ${c.userId} AND i.id <> ${c.inviteId} AND i.accepted_at IS NULL
                        AND i.revoked_at IS NULL AND now() < i.expires_at) AS needed`);
    const remove = needed?.needed !== true;
    if (remove) {
      await tx
        .delete(accounts)
        .where(and(eq(accounts.userId, c.userId), eq(accounts.providerId, "credential")));
      await tx.delete(twoFactors).where(eq(twoFactors.userId, c.userId));
      await tx.execute(sql`DELETE FROM passkeys WHERE user_id = ${c.userId}`);
      await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, c.userId));
      await tx.delete(sessions).where(eq(sessions.userId, c.userId));
      // Security review MEDIUM 2: which account lost its password, and through which invite (no address).
      await audit(tx, {
        actor: scope,
        action: "staff.invite_credential_removed",
        entity: "user",
        entityId: c.userId,
        meta: { inviteId: c.inviteId },
      });
    }
    await tx
      .update(staffInvites)
      .set({ sweptAt: sql`now()` })
      .where(eq(staffInvites.id, c.inviteId));
    return remove;
  });
}

// ── Invitee accounts (auth scope) ───────────────────────────────────────────────────────────────────────────

/**
 * The invite gave this user a password (security review MEDIUM 2): the account-takeover-sensitive step, recorded
 * in the same transaction. No address; the user, the invite and whether the account existed.
 */
function auditPasswordSet(
  tx: Transaction,
  scope: AuthScope,
  input: { userId: string; inviteId: string; ip: string },
  existingAccount: boolean,
): Promise<void> {
  return audit(tx, {
    actor: scope,
    action: "staff.invite_password_set",
    entity: "user",
    entityId: input.userId,
    meta: { inviteId: input.inviteId, existingAccount },
    ip: input.ip,
  });
}

/**
 * Creates the invitee's account (verified address: the invite token proved it) with its password credential, and
 * records on the invite that it gave this password, in one transaction.
 */
export async function createInviteAccount(
  scope: AuthScope,
  input: {
    userId: string;
    email: string;
    name: string;
    passwordHash: string;
    tokenHash: string;
    inviteId: string;
    ip: string;
  },
): Promise<boolean> {
  return poolFor(scope).transaction(async (tx) => {
    await tx.insert(users).values({
      id: input.userId,
      email: input.email,
      name: input.name,
      emailVerified: true,
    });
    await tx.insert(accounts).values({
      userId: input.userId,
      providerId: "credential",
      accountId: input.userId,
      password: input.passwordHash,
    });
    const [mark] = await tx.execute<{ ok: boolean }>(
      sql`SELECT staff_invite_mark_credential(${input.tokenHash}, ${input.userId}::uuid) AS ok`,
    );
    if (mark?.ok !== true) throw new Error("createInviteAccount: invite no longer open");
    await auditPasswordSet(tx, scope, input, false);
    return true;
  });
}

/**
 * Gives an existing customer account a password (C-25: the accounts trigger ends every session it has) and records
 * it on the invite, in one transaction. Name updated to what they typed.
 */
export async function addInvitePassword(
  scope: AuthScope,
  input: {
    userId: string;
    name: string;
    passwordHash: string;
    tokenHash: string;
    inviteId: string;
    ip: string;
  },
): Promise<void> {
  await poolFor(scope).transaction(async (tx) => {
    await tx.insert(accounts).values({
      userId: input.userId,
      providerId: "credential",
      accountId: input.userId,
      password: input.passwordHash,
    });
    await tx.update(users).set({ name: input.name }).where(eq(users.id, input.userId));
    const [mark] = await tx.execute<{ ok: boolean }>(
      sql`SELECT staff_invite_mark_credential(${input.tokenHash}, ${input.userId}::uuid) AS ok`,
    );
    if (mark?.ok !== true) throw new Error("addInvitePassword: invite no longer open");
    await auditPasswordSet(tx, scope, input, true);
  });
}
