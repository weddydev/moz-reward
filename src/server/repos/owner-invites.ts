import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { shopStaff, staffInvites } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * Owner invites an admin issues for a shop it activated (P2-09): the first one at activation, the open one an
 * admin may re-send, and the re-issue the `email:shop-activated` job writes. The owner side of invites (an owner
 * inviting staff, accepting) lives in `staff.ts`. Every function runs in the caller's transaction (`tx`).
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
 * for an invite it issued, while the shop has no active owner. Null = closed, gone or not this admin's to re-send.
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
            eq(staffInvites.role, "owner"),
            sql`${staffInvites.acceptedAt} IS NULL`,
            sql`${staffInvites.revokedAt} IS NULL`,
          ),
        )
        .returning({ id: staffInvites.id, sendCount: staffInvites.sendCount }),
    tx,
  );
  return row ?? null;
}
