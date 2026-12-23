import "server-only";
import { and, asc, count, eq, exists, gt, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  dataRequests,
  memberships,
  receipts,
  rewards,
  shops,
  shopStaff,
  uploads,
  users,
} from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

/**
 * P5-01 self-service deletion (plan docs/plans/p5-01.md §2; migration 0139). The definer `customer_deletion_start`
 * (owner moz_deletion_start) is the only writer of a customer's own deletion request; the backstop reads pending
 * deletion requests as the worker.
 */

export type DeletionStartOutcome =
  | { outcome: "started" | "pending"; requestId: string }
  | { outcome: "forbidden" | "admin" | "sole_owner" | "team" };

/** Runs `customer_deletion_start` for the signed-in customer, in the caller's transaction. */
export async function startDeletionRow(
  scope: CustomerScope,
  tx: Transaction,
  newRequestId: string,
): Promise<DeletionStartOutcome> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: string; request_id: string | null }>(
        sql`SELECT outcome, request_id FROM public.customer_deletion_start(${newRequestId}::uuid)`,
      ),
    tx,
  );
  const row = [...rows][0];
  if ((row?.outcome === "started" || row?.outcome === "pending") && row.request_id) {
    return { outcome: row.outcome, requestId: row.request_id };
  }
  if (row?.outcome === "admin" || row?.outcome === "sole_owner" || row?.outcome === "team") {
    return { outcome: row.outcome };
  }
  return { outcome: "forbidden" };
}

export type PendingDeletion = {
  id: string;
  userId: string;
  source: "admin" | "self" | "retention";
  requestedBy: string | null;
  requestedAt: Date;
  /** When the customer confirmed a request somebody else opened. */
  selfConfirmedAt: Date | null;
  dueAt: Date;
};

const pendingDeletionColumns = {
  id: dataRequests.id,
  userId: dataRequests.userId,
  source: dataRequests.source,
  requestedBy: dataRequests.requestedBy,
  requestedAt: dataRequests.requestedAt,
  selfConfirmedAt: dataRequests.selfConfirmedAt,
  dueAt: dataRequests.dueAt,
};

/** The customer's own deletion: a request they opened, or somebody else's that they confirmed (0149). */
const customersOwn = or(eq(dataRequests.source, "self"), isNotNull(dataRequests.selfConfirmedAt));
/** When the customer asked for it (`customersOwn` requests). */
const customerAskedAt = sql`coalesce(${dataRequests.selfConfirmedAt}, ${dataRequests.requestedAt})`;

/** The customers' own deletions still pending that they asked for at or before `before` (oldest first). */
export async function staleSelfDeletions(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<PendingDeletion[]> {
  return withScope(scope, (q) =>
    q
      .select(pendingDeletionColumns)
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.kind, "deletion"),
          customersOwn,
          eq(dataRequests.status, "pending"),
          lte(customerAskedAt, sql`${before.toISOString()}::timestamptz`),
        ),
      )
      .orderBy(asc(customerAskedAt))
      .limit(limit),
  );
}

/** Every pending deletion request (any source) due at or before `dueBy` (soonest first). */
export async function deletionsDueBy(
  scope: SystemScope,
  dueBy: Date,
  limit: number,
): Promise<PendingDeletion[]> {
  return withScope(scope, (q) =>
    q
      .select(pendingDeletionColumns)
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.kind, "deletion"),
          eq(dataRequests.status, "pending"),
          lte(dataRequests.dueAt, dueBy),
        ),
      )
      .orderBy(asc(dataRequests.dueAt))
      .limit(limit),
  );
}

/** Whether a deletion the customer asked for is pending (the export-ready mail skips such an account [11]). */
export async function hasPendingSelfDeletion(scope: SystemScope, userId: string): Promise<boolean> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ id: dataRequests.id })
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.userId, userId),
          eq(dataRequests.kind, "deletion"),
          customersOwn,
          eq(dataRequests.status, "pending"),
        ),
      )
      .limit(1),
  );
  return row !== undefined;
}

/**
 * Whether the scope's user is the only active owner of its shop, and the shop isn't closed (the `sole_owner` rule of
 * `customer_deletion_start`, read only). RLS (shops_own, shop_staff_shop) shows nothing once the seat is gone.
 */
export async function isOnlyOwner(scope: ShopScope): Promise<boolean> {
  const owners = await withScope(scope, (q) =>
    q
      .select({ userId: shopStaff.userId })
      .from(shopStaff)
      .innerJoin(shops, eq(shops.id, shopStaff.shopId))
      .where(
        and(
          eq(shopStaff.shopId, scope.shopId),
          eq(shopStaff.role, "owner"),
          eq(shopStaff.active, true),
          ne(shops.status, "closed"),
        ),
      )
      .limit(2),
  );
  return owners.length === 1 && owners[0]?.userId === scope.userId;
}

const exported = alias(dataRequests, "exported");

export type ErasedWithFiles = { id: string; userId: string };

/**
 * Finished deletion requests (any source) whose erased account still has stored files: the same files
 * `removeErasedFiles` deletes (exports, receipt photos, listing photos). Oldest first.
 */
export async function erasedWithFilesLeft(
  scope: SystemScope,
  limit: number,
): Promise<ErasedWithFiles[]> {
  return withScope(scope, (q) =>
    q
      .select({ id: dataRequests.id, userId: dataRequests.userId })
      .from(dataRequests)
      .innerJoin(users, eq(users.id, dataRequests.userId))
      .where(
        and(
          eq(dataRequests.kind, "deletion"),
          eq(dataRequests.status, "completed"),
          isNotNull(users.erasedAt),
          or(
            exists(
              q
                .select({ id: exported.id })
                .from(exported)
                .where(and(eq(exported.userId, users.id), isNotNull(exported.fileKey))),
            ),
            exists(
              q
                .select({ id: uploads.id })
                .from(uploads)
                .where(
                  and(
                    eq(uploads.ownerUserId, users.id),
                    sql`${uploads.purpose}::text = 'listing'`,
                    eq(uploads.status, "ready"),
                  ),
                ),
            ),
            exists(
              q
                .select({ id: uploads.id })
                .from(receipts)
                .innerJoin(memberships, eq(memberships.id, receipts.membershipId))
                .innerJoin(uploads, eq(uploads.id, receipts.photoUploadId))
                .where(and(eq(memberships.userId, users.id), eq(uploads.status, "ready"))),
            ),
          ),
        ),
      )
      .orderBy(asc(dataRequests.finishedAt))
      .limit(limit),
  );
}

export type UnredeemedAtShop = { shopName: string; count: number };

/**
 * The deletion confirm's list (P5-01 brief: "names the customer's unredeemed rewards (count per shop) before they
 * agree"): each current membership's rewards not yet redeemed and not expired, per shop, by shop name. Shops with
 * none are left out. RLS (memberships_own, rewards_own_read, shops_public) behind the `ownedBy` filter.
 */
export async function ownUnredeemedRewards(
  scope: CustomerScope,
  now: Date = new Date(),
): Promise<UnredeemedAtShop[]> {
  return withScope(scope, (q) =>
    q
      .select({ shopName: shops.name, count: count().mapWith(Number) })
      .from(rewards)
      .innerJoin(memberships, eq(memberships.id, rewards.membershipId))
      .innerJoin(shops, eq(shops.id, rewards.shopId))
      .where(
        and(
          ownedBy(memberships.userId, scope),
          isNull(memberships.leftAt),
          isNull(rewards.redeemedAt),
          gt(rewards.expiresAt, now),
        ),
      )
      .groupBy(shops.id, shops.name)
      .orderBy(asc(shops.name)),
  );
}
