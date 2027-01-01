import "server-only";
import { and, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { AuthScope, ShopScope, SystemScope, ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  accounts,
  adminInvites,
  adminMembers,
  sessions,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { audit } from "@/server/services/audit";
import { poolFor, transaction, withScope } from "./_base";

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
  /** `join`: an invite to the team. `reenrol`: a member's two-step set-up link after an admin's reset (P5-14). */
  kind: StaffInviteKind;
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
  kind: staffInvites.kind,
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

/** The open row for an address in this shop (of either kind, expired or not), locked for the caller's transaction. */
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

/** New token, the 7 days again (the old link stops working in the same UPDATE). Null = not an open `join` any more. */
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
            eq(staffInvites.kind, "join"),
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

export type StaffInviteKind = (typeof staffInvites.$inferSelect)["kind"];
export type InviteStatus = "open" | "expired" | "revoked" | "accepted" | "shop_closed" | "unknown";

export type InvitePreview = {
  status: InviteStatus;
  inviteId: string | null;
  shopName: string | null;
  role: ShopRole | null;
  email: string | null;
  expiresAt: Date | null;
  /** P5-14: `reenrol` = an active member's new second factor after a reset, for `targetUserId` only. */
  kind: StaffInviteKind | null;
  targetUserId: string | null;
};

export async function previewInvite(scope: AuthScope, tokenHash: string): Promise<InvitePreview> {
  const rows = await poolFor(scope).execute<{
    status: InviteStatus;
    invite_id: string | null;
    shop_name: string | null;
    role: ShopRole | null;
    email: string | null;
    expires_at: Date | string | null;
    kind: StaffInviteKind | null;
    target_user_id: string | null;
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
    kind: r.kind,
    targetUserId: r.target_user_id,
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
  tx?: Transaction,
): Promise<boolean> {
  const rows = await (tx ?? poolFor(scope)).execute<{ ok: boolean }>(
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
  /** P5-14: their password was reset by an emailed link in the last 72 h and no second factor predates it. */
  | "password_reset"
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
): Promise<{
  userId: string;
  hasPassword: boolean;
  isAdmin: boolean;
  isActiveAdmin: boolean;
  /** Active on any shop's team (P5-14: such an account enrols a factor only under its own `reenrol`). */
  isActiveMember: boolean;
} | null> {
  const [user] = await poolFor(scope)
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (!user) return null;
  const [credential, admin, member] = await Promise.all([
    poolFor(scope)
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, user.id), eq(accounts.providerId, "credential")))
      .limit(1),
    poolFor(scope)
      .select({ id: adminMembers.userId, active: adminMembers.active })
      .from(adminMembers)
      .where(eq(adminMembers.userId, user.id))
      .limit(1),
    poolFor(scope)
      .select({ id: shopStaff.id })
      .from(shopStaff)
      .where(and(eq(shopStaff.userId, user.id), eq(shopStaff.active, true)))
      .limit(1),
  ]);
  return {
    userId: user.id,
    hasPassword: credential.length > 0,
    isAdmin: admin.length > 0,
    isActiveAdmin: admin[0]?.active === true,
    isActiveMember: member.length > 0,
  };
}

/**
 * P5-14 (rule 4): whether the account has a second factor it can sign in with (an authenticator that is on and
 * verified, or a passkey), and whether it is active on any shop's team. One statement, one snapshot. `verified` may be
 * NULL (the column allows it and the library reads that as verified): here only true counts.
 */
export async function factorState(
  scope: AuthScope,
  userId: string,
): Promise<{ confirmed: boolean; onTeam: boolean }> {
  const rows = await poolFor(scope).execute<{ confirmed: boolean; on_team: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM passkeys WHERE user_id = ${userId}::uuid)
           OR EXISTS (SELECT 1 FROM two_factors t JOIN users u ON u.id = t.user_id
                       WHERE t.user_id = ${userId}::uuid AND t.verified IS TRUE AND u.two_factor_enabled) AS confirmed,
           EXISTS (SELECT 1 FROM shop_staff WHERE user_id = ${userId}::uuid AND active) AS on_team`);
  const row = [...rows][0];
  if (!row) throw new Error("factorState: no row");
  return { confirmed: row.confirmed, onTeam: row.on_team };
}

/** The id of the authenticator row an enrolment is about to verify, or null. */
export async function twoFactorId(scope: AuthScope, userId: string): Promise<string | null> {
  const [row] = await poolFor(scope)
    .select({ id: twoFactors.id })
    .from(twoFactors)
    .where(eq(twoFactors.userId, userId))
    .limit(1);
  return row?.id ?? null;
}

/**
 * P5-14: takes back an enrolment its `reenrol` link no longer covers (revoked, expired or overtaken by another reset
 * while the code was being checked). Under the users row's lock, as the reset: `factorId` (the very row that was
 * verified, so never one enrolled since) and `sessionId` go, and the account's flag goes off unless a verified
 * authenticator is there. With both null only a flag left on by an enrolment that failed half-way is put right.
 */
export async function undoEnrolment(
  scope: AuthScope,
  input: { userId: string; factorId: string | null; sessionId: string | null },
): Promise<void> {
  await transaction(scope, async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("update");
    if (input.sessionId) await tx.delete(sessions).where(eq(sessions.id, input.sessionId));
    if (input.factorId) {
      await tx
        .delete(twoFactors)
        .where(and(eq(twoFactors.id, input.factorId), eq(twoFactors.userId, input.userId)));
    }
    await tx.execute(sql`
      UPDATE users SET two_factor_enabled = false
       WHERE id = ${input.userId}::uuid AND two_factor_enabled
         AND NOT EXISTS (SELECT 1 FROM two_factors t WHERE t.user_id = users.id AND t.verified IS TRUE)`);
  });
}

/**
 * Whether the address has an open, unexpired invite at any shop or to the admin team (P2-15; the staging seed check
 * exempts these).
 */
export async function hasOpenInvite(scope: SystemScope, email: string): Promise<boolean> {
  const address = email.toLowerCase();
  const [row] = await poolFor(scope).execute<{ open: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM staff_invites WHERE email = ${address} AND accepted_at IS NULL
                     AND revoked_at IS NULL AND now() < expires_at)
        OR EXISTS (SELECT 1 FROM admin_invites WHERE email = ${address} AND accepted_at IS NULL
                     AND revoked_at IS NULL AND now() < expires_at) AS open`);
  return row?.open === true;
}

// ── Worker: credentials an unaccepted invite left behind (design check MEDIUM 4) ────────────────────────────

export type SweepCandidate = { inviteId: string; userId: string; source: "staff" | "admin" };

/** Whether an invite of either kind is open for the account's address. An ended invite is never open. */
const openInviteFor = (userId: SQL) => sql`(
  EXISTS (SELECT 1 FROM staff_invites i JOIN users u ON lower(u.email) = i.email
           WHERE u.id = ${userId} AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at)
  OR EXISTS (SELECT 1 FROM admin_invites i JOIN users u ON lower(u.email) = i.email
           WHERE u.id = ${userId} AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at))`;

/**
 * Ended invites (revoked, or expired) that gave a password and haven't been looked at yet, staff and (P2-15) admin
 * invites alike. While another invite is open for the account they wait: if that one ends too without giving a
 * password, nothing else would take this one's back.
 */
export async function readSweepCandidates(
  scope: SystemScope,
  limit: number,
): Promise<SweepCandidate[]> {
  const rows = await poolFor(scope).execute<{
    invite_id: string;
    user_id: string;
    source: "staff" | "admin";
  }>(sql`
    SELECT invite_id, user_id, source FROM (
      SELECT id AS invite_id, credential_user_id AS user_id, 'staff' AS source, expires_at FROM staff_invites
       WHERE credential_user_id IS NOT NULL AND accepted_at IS NULL AND swept_at IS NULL
         AND (revoked_at IS NOT NULL OR expires_at < now())
      UNION ALL
      SELECT id, credential_user_id, 'admin', expires_at FROM admin_invites
       WHERE credential_user_id IS NOT NULL AND accepted_at IS NULL AND swept_at IS NULL
         AND (revoked_at IS NOT NULL OR expires_at < now())
    ) due WHERE NOT ${openInviteFor(sql`due.user_id`)}
    ORDER BY expires_at LIMIT ${limit}`);
  return [...rows].map((r) => ({ inviteId: r.invite_id, userId: r.user_id, source: r.source }));
}

/**
 * Takes the password, authenticator and passkeys back from `userId` when nothing still needs them (P2-15 design check
 * MEDIUM 5: one check over both invite tables and both team tables): no team row at any shop, no admin row, no other
 * open invite of either kind for the address. The user's rows in both invite tables are locked first, so a concurrent
 * accept or enrolment can't slip in between the check and the delete. The account's invite lock comes before them, as
 * in the accepts and the password resets (0159), or the two could deadlock over its password and users rows (P5-14,
 * security review LOW). Marks the invite swept, unless only another open invite kept the password: then it waits for that
 * one to end (`readSweepCandidates`). Returns whether it removed.
 */
export async function sweepInviteCredential(
  scope: SystemScope,
  c: SweepCandidate,
): Promise<boolean> {
  return poolFor(scope).transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`invite_accept:${c.userId}`}, 0))`,
    );
    await tx.execute(sql`
      SELECT i.id FROM staff_invites i JOIN users u ON lower(u.email) = i.email OR i.credential_user_id = u.id
       WHERE u.id = ${c.userId} FOR UPDATE OF i`);
    await tx.execute(sql`
      SELECT i.id FROM admin_invites i JOIN users u ON lower(u.email) = i.email OR i.credential_user_id = u.id
       WHERE u.id = ${c.userId} FOR UPDATE OF i`);
    const [needed] = await tx.execute<{ team: boolean; invited: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM shop_staff WHERE user_id = ${c.userId})
          OR EXISTS (SELECT 1 FROM admin_members WHERE user_id = ${c.userId}) AS team,
             EXISTS (SELECT 1 FROM staff_invites i JOIN users u ON lower(u.email) = i.email
                      WHERE u.id = ${c.userId}
                        AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at)
          OR EXISTS (SELECT 1 FROM admin_invites i JOIN users u ON lower(u.email) = i.email
                      WHERE u.id = ${c.userId}
                        AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at)
          AS invited`);
    if (needed?.invited && !needed.team) return false;
    const remove = needed?.team !== true;
    if (remove) {
      await tx
        .delete(accounts)
        .where(and(eq(accounts.userId, c.userId), eq(accounts.providerId, "credential")));
      await tx.delete(twoFactors).where(eq(twoFactors.userId, c.userId));
      await tx.execute(sql`DELETE FROM passkeys WHERE user_id = ${c.userId}`);
      await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, c.userId));
      await tx.delete(sessions).where(eq(sessions.userId, c.userId));
      // Security review MEDIUM 2 (P2-04) / design check LOW 6 (P2-15): which account lost its password, and through
      // which invite (no address).
      const entry = {
        actor: scope,
        entity: "user",
        entityId: c.userId,
        meta: { inviteId: c.inviteId },
      };
      if (c.source === "admin") {
        await audit(tx, { ...entry, action: "admin.invite_credential_swept" });
      } else {
        await audit(tx, { ...entry, action: "staff.invite_credential_removed" });
      }
    }
    if (c.source === "admin") {
      await tx
        .update(adminInvites)
        .set({ sweptAt: sql`now()` })
        .where(eq(adminInvites.id, c.inviteId));
    } else {
      await tx
        .update(staffInvites)
        .set({ sweptAt: sql`now()` })
        .where(eq(staffInvites.id, c.inviteId));
    }
    return remove;
  });
}

/** Days an ended invite keeps the address it was sent to (COMPLIANCE §2.6 "Closed team invites"; 0168's guards too). */
export const CLOSED_INVITE_ADDRESS_DAYS = 30;

/**
 * Replaces the address of team and admin invites that ended (accepted, revoked or expired) over 30 days ago with the placeholder
 * an erasure writes; the rows stay. An expired one is closed in the same write, so nobody re-sends it to a placeholder.
 * Left alone: an invite whose credential the sweep hasn't looked at, and an expired owner invite of a shop without an
 * active owner (an admin still re-sends those: `readOpenOwnerInvite`) until that shop has been closed for over 30 days
 * (nobody can join a closed shop). Two-step set-up links (`reenrol`) go too, an owner's as well: nobody re-sends one
 * after its 24 hours. The guards of 0168 let the worker write no other address on those and on admin invites. Returns
 * how many changed, at most `limit`; a row a re-send or an accept is holding waits for the next run. An audit row in the
 * same transaction names the invites, never an address.
 */
export function clearClosedInviteAddresses(scope: SystemScope, limit: number): Promise<number> {
  return poolFor(scope).transaction(async (tx) => {
    const ids = await clearAddresses(tx, limit);
    if (ids.length > 0) {
      await audit(tx, {
        actor: scope,
        action: "system.sweep",
        entity: "staff_invites",
        meta: { job: "staff-invites-sweep", closedInvites: ids },
      });
    }
    return ids.length;
  });
}

async function clearAddresses(tx: Transaction, limit: number): Promise<string[]> {
  const team = await tx.execute<{ id: string }>(sql`
    WITH due AS (
      SELECT i.id FROM staff_invites i
       WHERE i.email <> 'erased+' || i.id::text || '@erased.invalid'
         AND coalesce(i.accepted_at, i.revoked_at, i.expires_at)
             < now() - make_interval(days => ${CLOSED_INVITE_ADDRESS_DAYS})
         AND (i.credential_user_id IS NULL OR i.accepted_at IS NOT NULL OR i.swept_at IS NOT NULL)
         AND (i.kind = 'reenrol' OR i.role <> 'owner' OR i.accepted_at IS NOT NULL OR i.revoked_at IS NOT NULL
              OR EXISTS (SELECT 1 FROM shop_staff s
                          WHERE s.shop_id = i.shop_id AND s.role = 'owner' AND s.active)
              OR EXISTS (SELECT 1 FROM shops h
                          WHERE h.id = i.shop_id AND h.status = 'closed'
                            AND h.closed_at < now() - make_interval(days => ${CLOSED_INVITE_ADDRESS_DAYS})))
       ORDER BY i.id LIMIT ${limit} FOR UPDATE OF i SKIP LOCKED
    )
    UPDATE staff_invites i
       SET email = 'erased+' || i.id::text || '@erased.invalid',
           revoked_at = CASE WHEN i.accepted_at IS NULL THEN coalesce(i.revoked_at, now()) END
      FROM due WHERE i.id = due.id
    RETURNING i.id`);
  const ids = [...team].map((r) => r.id);
  if (ids.length >= limit) return ids;
  const admin = await tx.execute<{ id: string }>(sql`
    WITH due AS (
      SELECT i.id FROM admin_invites i
       WHERE i.email <> 'erased+' || i.id::text || '@erased.invalid'
         AND coalesce(i.accepted_at, i.revoked_at, i.expires_at)
             < now() - make_interval(days => ${CLOSED_INVITE_ADDRESS_DAYS})
         AND (i.credential_user_id IS NULL OR i.accepted_at IS NOT NULL OR i.swept_at IS NOT NULL)
       ORDER BY i.id LIMIT ${limit - ids.length} FOR UPDATE OF i SKIP LOCKED
    )
    UPDATE admin_invites i
       SET email = 'erased+' || i.id::text || '@erased.invalid',
           revoked_at = CASE WHEN i.accepted_at IS NULL THEN coalesce(i.revoked_at, now()) END
      FROM due WHERE i.id = due.id
    RETURNING i.id`);
  return [...ids, ...[...admin].map((r) => r.id)];
}

// ── Invitee accounts (auth scope) ───────────────────────────────────────────────────────────────────────────

/**
 * The invite gave this user a password (security review MEDIUM 2): the account-takeover-sensitive step, recorded
 * in the same transaction. No address; the user, the invite and whether the account existed.
 */
function auditPasswordSet(
  tx: Transaction,
  scope: AuthScope,
  input: { userId: string; inviteId: string; ip: string; team: InviteTeam },
  existingAccount: boolean,
): Promise<void> {
  return audit(tx, {
    actor: scope,
    action: "staff.invite_password_set",
    entity: "user",
    entityId: input.userId,
    meta: { inviteId: input.inviteId, existingAccount, team: input.team },
    ip: input.ip,
  });
}

/** Which invite table the token belongs to (P2-15: admin invites give a password the same way). */
export type InviteTeam = "shop" | "admin";

/** Records on the invite that it gave `userId` its password (each table's own definer). */
async function markCredential(
  tx: Transaction,
  team: InviteTeam,
  tokenHash: string,
  userId: string,
): Promise<boolean> {
  const [mark] = await tx.execute<{ ok: boolean }>(
    team === "admin"
      ? sql`SELECT admin_invite_mark_credential(${tokenHash}, ${userId}::uuid) AS ok`
      : sql`SELECT staff_invite_mark_credential(${tokenHash}, ${userId}::uuid) AS ok`,
  );
  return mark?.ok === true;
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
    team: InviteTeam;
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
    if (!(await markCredential(tx, input.team, input.tokenHash, input.userId))) {
      throw new Error("createInviteAccount: invite no longer open");
    }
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
    team: InviteTeam;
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
    if (!(await markCredential(tx, input.team, input.tokenHash, input.userId))) {
      throw new Error("addInvitePassword: invite no longer open");
    }
    await auditPasswordSet(tx, scope, input, true);
  });
}
