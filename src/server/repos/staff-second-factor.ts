import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { ResetLink } from "@/lib/staff-second-factor";
import type { AdminScope, AuthScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { shopStaff, shops, staffInvites, users } from "@/server/db/schema";
import { poolFor, withScope } from "./_base";

/**
 * An admin owner's two-step reset for a shop team member (P5-14, docs/plans/fu-A-mfareset.md): the definer call, who is
 * told, the link's row for its mail job, and what the admin shop page shows. The database is the wall (0153: definer,
 * guard, `staff_invites_admin_reenrol_mail`).
 */

export type StaffResetStatus =
  | "reset"
  | "self"
  | "admin"
  | "not_member"
  | "owner_elsewhere"
  | "unavailable"
  /** Their password was reset by an emailed link in the last 72 h (0157, docs/plans/fu-A-pwreset.md rule 4). */
  | "password_reset"
  | "shop_closed"
  | "limited";

/** `admin_reset_staff_second_factor` (0153 §5): every check, delete and the new link's row, in the caller's transaction. */
// admin-scope: the definer checks the caller is an active admin owner and the target an active member of that shop
export async function resetStaffSecondFactorRow(
  scope: AdminScope,
  input: { shopId: string; userId: string; inviteId: string; tokenHash: string },
  tx: Transaction,
): Promise<{ status: StaffResetStatus; revokedInvites: number; otherShops: number }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ status: StaffResetStatus; revoked_invites: number; other_shops: number }>(
        sql`SELECT * FROM public.admin_reset_staff_second_factor(${input.shopId}::uuid, ${input.userId}::uuid, ${input.inviteId}::uuid, ${input.tokenHash})`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("resetStaffSecondFactorRow: no row");
  return { status: r.status, revokedInvites: r.revoked_invites, otherShops: r.other_shops };
}

/** The target's role at that shop, for the check that goes with it; read after the definer locked their team rows. */
// admin-scope: the one member an audited reset is for, inside its transaction
export async function staffRoleAt(
  scope: AdminScope,
  input: { shopId: string; userId: string },
  tx: Transaction,
): Promise<"owner" | "staff" | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ role: shopStaff.role })
        .from(shopStaff)
        .where(
          and(
            eq(shopStaff.userId, input.userId),
            sql`${shopStaff.shopId} = ${input.shopId}::uuid`,
            eq(shopStaff.active, true),
          ),
        )
        .limit(1),
    tx,
  );
  return row?.role ?? null;
}

/**
 * The other active owners of every shop the person is active at, one row each, with the shop the notice names (the
 * reset's own shop when they own that one). A password reset by email (P5-14) has no shop of its own.
 */
// admin-scope: who to tell about one audited reset, inside its transaction
export async function otherOwnersToTell(
  scope: AdminScope | AuthScope,
  input: { shopId?: string; userId: string },
  tx: Transaction,
): Promise<{ ownerId: string; shopId: string }[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ owner_id: string; shop_id: string }>(sql`
        SELECT DISTINCT ON (o.user_id) o.user_id AS owner_id, o.shop_id
          FROM shop_staff o
         WHERE o.role = 'owner' AND o.active AND o.user_id <> ${input.userId}::uuid
           AND o.shop_id IN (SELECT m.shop_id FROM shop_staff m
                              WHERE m.user_id = ${input.userId}::uuid AND m.active)
         ORDER BY o.user_id, (o.shop_id = ${input.shopId ?? null}::uuid) DESC NULLS LAST, o.shop_id`),
    tx,
  );
  return [...rows].map((r) => ({ ownerId: r.owner_id, shopId: r.shop_id }));
}

/**
 * The link's row for its mail job, or null when there is nothing to mail: used to enrol, closed, past its day, made by
 * another admin, or the maker is no longer an active admin owner (`app_admin_role()` reads that now).
 */
// admin-scope: the one re-enrolment link this job was queued for
export async function readReenrolForMail(
  scope: AdminScope,
  inviteId: string,
): Promise<{ email: string; shopName: string } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        email: staffInvites.email,
        shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
      })
      .from(staffInvites)
      .innerJoin(shops, eq(shops.id, staffInvites.shopId))
      .where(and(mailable(scope, inviteId), sql`public.app_admin_role() = 'owner'`))
      .limit(1),
  );
  return row ?? null;
}

/** The rows the guard lets this admin put a new token on (0153 §3). */
const mailable = (scope: AdminScope, inviteId: string) =>
  and(
    eq(staffInvites.id, inviteId),
    eq(staffInvites.kind, "reenrol"),
    eq(staffInvites.invitedBy, scope.userId),
    isNull(staffInvites.acceptedAt),
    isNull(staffInvites.revokedAt),
    isNull(staffInvites.enrolledAt),
    sql`now() < ${staffInvites.expiresAt}`,
    sql`now() <= ${staffInvites.createdAt} + interval '24 hours'`,
  );

/** Puts the token that is about to be mailed on the link, for 24 h. Null = no longer this admin's to mail. */
// admin-scope: an audited send of one re-enrolment link by the admin owner who made it
export async function rotateReenrolToken(
  scope: AdminScope,
  inviteId: string,
  tokenHash: string,
  tx: Transaction,
): Promise<{ id: string; shopId: string; sendCount: number } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(staffInvites)
        .set({
          tokenHash,
          expiresAt: sql`now() + interval '24 hours'`,
          sendCount: sql`${staffInvites.sendCount} + 1`,
        })
        .where(mailable(scope, inviteId))
        .returning({
          id: staffInvites.id,
          shopId: staffInvites.shopId,
          sendCount: staffInvites.sendCount,
        }),
    tx,
  );
  return row ?? null;
}

/** What a shop owner's notice needs, read when it is sent; null when they no longer own that shop. */
export async function readStaffResetNotice(
  scope: SystemScope,
  input: { ownerId: string; shopId: string; userId: string },
): Promise<{ email: string; shopName: string; memberName: string | null } | null> {
  const [row] = await poolFor(scope)
    .select({
      email: users.email,
      shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
      memberName: sql<
        string | null
      >`(SELECT m.name FROM users m WHERE m.id = ${input.userId}::uuid)`,
    })
    .from(shopStaff)
    .innerJoin(users, eq(users.id, shopStaff.userId))
    .innerJoin(shops, eq(shops.id, shopStaff.shopId))
    .where(
      and(
        sql`${shopStaff.shopId} = ${input.shopId}::uuid`,
        eq(shopStaff.userId, input.ownerId),
        eq(shopStaff.role, "owner"),
        eq(shopStaff.active, true),
        isNull(users.erasedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export type StaffResetFacts = {
  userId: string;
  /** Any admin row, active or not: never reset from here. */
  isAdmin: boolean;
  /** Staff here but an owner elsewhere: reset from the shop they own. */
  ownerElsewhere: boolean;
  /** Other shops they are active at (the reset signs them out there too). */
  otherShops: number;
  /** The open link of this shop's latest reset. */
  link: ResetLink | null;
};

/**
 * For each active member of one shop: whether a reset can be offered, and how the last one's link stands. `mailed` reads
 * the `link_sent` audit row of the token now on the link: a later rotation whose mail failed is not a sent one.
 */
// admin-scope: one shop's team, inside the admin owner's audited adminRead of its page
export async function listStaffResetFacts(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<StaffResetFacts[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        user_id: string;
        is_admin: boolean;
        owner_elsewhere: boolean;
        other_shops: number;
        mailed: boolean;
        created_at: Date | string | null;
        expires_at: Date | string | null;
      }>(sql`
        SELECT s.user_id,
               EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = s.user_id) AS is_admin,
               s.role <> 'owner' AND EXISTS (SELECT 1 FROM shop_staff o WHERE o.user_id = s.user_id
                 AND o.shop_id <> s.shop_id AND o.role = 'owner' AND o.active) AS owner_elsewhere,
               (SELECT count(*)::int FROM shop_staff o WHERE o.user_id = s.user_id
                 AND o.shop_id <> s.shop_id AND o.active) AS other_shops,
               i.created_at, i.expires_at,
               EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity = 'staff_invite' AND a.entity_id = i.id::text
                 AND a.action = 'staff.second_factor_link_sent' AND a.at >= i.created_at
                 AND a.meta->>'sendCount' = i.send_count::text) AS mailed
          FROM shop_staff s
          LEFT JOIN LATERAL (
            SELECT x.id, x.send_count, x.created_at, x.expires_at FROM staff_invites x
             WHERE x.shop_id = s.shop_id AND x.target_user_id = s.user_id AND x.kind = 'reenrol'
               AND x.accepted_at IS NULL AND x.revoked_at IS NULL
             ORDER BY x.created_at DESC LIMIT 1) i ON true
         WHERE s.shop_id = ${shopId}::uuid AND s.active
         LIMIT 100`),
    tx,
  );
  return [...rows].map((r) => ({
    userId: r.user_id,
    isAdmin: r.is_admin,
    ownerElsewhere: r.owner_elsewhere,
    otherShops: r.other_shops,
    link:
      r.created_at !== null && r.expires_at !== null
        ? {
            mailed: r.mailed,
            createdAt: new Date(r.created_at),
            expiresAt: new Date(r.expires_at),
          }
        : null,
  }));
}
