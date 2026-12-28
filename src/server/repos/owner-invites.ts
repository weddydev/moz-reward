import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { applications, type PlanType, shopStaff, shops, staffInvites } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * Owner invites an admin issues for a shop it activated (P2-09): the first one at activation, the open one an
 * admin may re-send, and the re-issue the `email:shop-activated` job writes, and what that job reads to send it. The owner side of invites (an owner
 * inviting staff, accepting) lives in `staff.ts`. `join` invites only: a two-step reset's `reenrol` (P5-14) is never
 * an owner invite. Every function runs in the caller's transaction (`tx`).
 */

/** The owner invite (token hash only; the mail job mints the token it sends). admin-scope: activation write. */
export async function insertOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; shopId: string; email: string; tokenHash: string },
): Promise<void> {
  await withScope(
    scope,
    (db) =>
      db.insert(staffInvites).values({
        id: v.id,
        shopId: v.shopId,
        email: v.email,
        role: "owner",
        perAwardLimit: null,
        tokenHash: v.tokenHash,
        expiresAt: sql`now() + interval '7 days'`,
        invitedBy: scope.userId,
      }),
    tx,
  );
}

/** Sends one invite may have (the `staff_invites_send_count` check). */
export const OWNER_INVITE_SENDS_MAX = 50;

export type OpenOwnerInvite = { id: string; email: string; expiresAt: Date; sendCount: number };

/**
 * The shop's open owner invite while the shop has no active owner: the one an admin owner/support may re-send (M5),
 * else null. The re-send itself still goes through `staff_invites_admin_reissue` in the `email:shop-activated` job.
 * admin-scope: the one shop named by the application being viewed or re-sent, inside the caller's audited read/write.
 */
export async function readOpenOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<OpenOwnerInvite | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({
          id: staffInvites.id,
          email: staffInvites.email,
          expiresAt: staffInvites.expiresAt,
          sendCount: staffInvites.sendCount,
        })
        .from(staffInvites)
        .where(
          and(
            eq(staffInvites.shopId, shopId as ShopId),
            eq(staffInvites.role, "owner"),
            eq(staffInvites.kind, "join"),
            sql`${staffInvites.acceptedAt} IS NULL`,
            sql`${staffInvites.revokedAt} IS NULL`,
            sql`NOT EXISTS (SELECT 1 FROM ${shopStaff} s WHERE s.shop_id = ${staffInvites.shopId}
                              AND s.role = 'owner' AND s.active)`,
          ),
        )
        .orderBy(desc(staffInvites.createdAt))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * Re-issues an open owner invite with a fresh token hash (the 0042 guard allows exactly this: new token, 7 days
 * again, one more send, enrolment forgotten). RLS `staff_invites_admin_reissue`: admin owner/support, or finance
 * for an invite it issued, while the shop has no active owner. Null = closed, gone, out of sends or not this admin's
 * to re-send.
 */
// admin-scope: an audited re-send of one owner invite (the activation mail job), not a cross-shop read.
export async function reissueOwnerInvite(
  scope: AdminScope,
  tx: Transaction,
  inviteId: string,
  tokenHash: string,
): Promise<{ id: string; sendCount: number } | null> {
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .update(staffInvites)
        .set({
          tokenHash,
          expiresAt: sql`now() + interval '7 days'`,
          sendCount: sql`${staffInvites.sendCount} + 1`,
          enrolledUserId: null,
          enrolledSessionId: null,
          enrolledAt: null,
        })
        .where(
          and(
            eq(staffInvites.id, inviteId),
            sql`${staffInvites.sendCount} < ${OWNER_INVITE_SENDS_MAX}`,
            eq(staffInvites.role, "owner"),
            eq(staffInvites.kind, "join"),
            sql`${staffInvites.acceptedAt} IS NULL`,
            sql`${staffInvites.revokedAt} IS NULL`,
          ),
        )
        .returning({ id: staffInvites.id, sendCount: staffInvites.sendCount }),
    tx,
  );
  return row ?? null;
}

export type OwnerInviteForMail = {
  id: string;
  shopId: string;
  email: string;
  open: boolean;
  sendCount: number;
  shopName: string;
  shopCode: string;
  ownerName: string | null;
};

/**
 * The activation mail's facts for one owner invite: the invite, its shop, and the applicant's name from the
 * application that created the shop. Read under the sending admin's scope (RLS: every admin reads invites, shops
 * and applications). The plan comes from `readOwnerInvitePlan` (C-136: support can't read `plans`).
 */
// admin-scope: the `email:shop-activated` job reads the one invite its producer created, not a listing.
export async function readOwnerInviteForMail(
  scope: AdminScope,
  inviteId: string,
): Promise<OwnerInviteForMail | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({
        id: staffInvites.id,
        shopId: staffInvites.shopId,
        email: staffInvites.email,
        open: sql<boolean>`(${staffInvites.acceptedAt} IS NULL AND ${staffInvites.revokedAt} IS NULL)`,
        sendCount: staffInvites.sendCount,
        shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
        shopCode: shops.shopCode,
        ownerName: sql<string | null>`${applications.payload} ->> 'ownerName'`,
      })
      .from(staffInvites)
      .innerJoin(shops, eq(shops.id, staffInvites.shopId))
      .leftJoin(applications, eq(applications.shopId, staffInvites.shopId))
      .where(
        and(
          eq(staffInvites.id, inviteId),
          eq(staffInvites.role, "owner"),
          eq(staffInvites.kind, "join"),
        ),
      )
      .limit(1),
  );
  return row ?? null;
}

/**
 * The plan of the shop an open owner invite belongs to, through the `owner_invite_plan` definer (0057, C-136):
 * admin support re-sends the activation mail but can't read `plans`, and the mail must never guess the plan.
 * Null = not an open owner invite, or the shop has no plan row.
 */
// admin-scope: the activation mail job's one invite, two columns, behind the definer's admin-role wall.
export async function readOwnerInvitePlan(
  scope: AdminScope,
  inviteId: string,
): Promise<{ plan: PlanType; expiresOn: string | null } | null> {
  const rows = await withScope(scope, (db) =>
    db.execute<{ plan_type: PlanType; expires_on: string | null }>(
      sql`SELECT plan_type, expires_on::text AS expires_on FROM public.owner_invite_plan(${inviteId}::uuid)`,
    ),
  );
  const [row] = [...rows];
  return row ? { plan: row.plan_type, expiresOn: row.expires_on } : null;
}
