import "server-only";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { erasureNotices, memberships, receipts, uploads } from "@/server/db/schema";
import { withScope } from "./_base";
import type { SweepRow } from "./uploads";

/*
 * Erasure (P2-13 step E, PRODUCT §17, COMPLIANCE §2; plan §6; migration 0074). The one routine is the definer
 * `customer_erase` (owner moz_erasure, EXECUTE for the worker only): it anonymises the account a pending deletion
 * request names, in the caller's transaction. The admin's "Erase now" reads `customer_erasure_blocker` first so a
 * refusal is answered at once; the definer decides again under the shop owners' locks.
 */

/** Why an account can't be erased now, or null when it can. */
export type ErasureBlocker = "missing" | "erased" | "admin" | "sole_owner";

// admin-scope: the definer re-checks the caller is an admin owner/support and reads the one account named
export async function customerErasureBlocker(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<ErasureBlocker | null> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ blocker: ErasureBlocker | null }>(
        sql`SELECT public.customer_erasure_blocker(${userId}::uuid) AS blocker`,
      ),
    tx,
  );
  return [...rows][0]?.blocker ?? null;
}

export type ErasureCounts = Record<string, number>;

export type ErasureOutcome =
  | { outcome: "erased"; userId: string; counts: ErasureCounts }
  | { outcome: "already"; userId: string }
  | { outcome: "invalid" | "not_pending" | "admin" | "sole_owner"; userId: string | null };

/** Runs the erasure the request names (definer `customer_erase`, in the caller's transaction). */
export async function eraseCustomerRow(
  scope: SystemScope,
  tx: Transaction,
  requestId: string,
): Promise<ErasureOutcome> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        outcome: ErasureOutcome["outcome"];
        user_id: string | null;
        counts: ErasureCounts | null;
      }>(sql`SELECT outcome, user_id, counts FROM public.customer_erase(${requestId}::uuid)`),
    tx,
  );
  const row = [...rows][0];
  if (row?.outcome === "erased" && row.user_id)
    return { outcome: "erased", userId: row.user_id, counts: row.counts ?? {} };
  if (row?.outcome === "already" && row.user_id) return { outcome: "already", userId: row.user_id };
  if (row && row.outcome !== "erased" && row.outcome !== "already")
    return { outcome: row.outcome, userId: row.user_id };
  return { outcome: "invalid", userId: null };
}

/** The erased account's old address, while its confirmation hasn't gone. */
export async function readErasureNotice(
  scope: SystemScope,
  requestId: string,
): Promise<{ email: string; createdAt: Date } | null> {
  const [row] = await withScope(scope, (db) =>
    db
      .select({ email: erasureNotices.email, createdAt: erasureNotices.createdAt })
      .from(erasureNotices)
      .where(eq(erasureNotices.requestId, requestId))
      .limit(1),
  );
  return row ?? null;
}

/** Forgets the old address (its confirmation went, or it is past keeping). */
export async function deleteErasureNotice(scope: SystemScope, requestId: string): Promise<void> {
  await withScope(scope, (db) =>
    db.delete(erasureNotices).where(eq(erasureNotices.requestId, requestId)),
  );
}

/** Old addresses kept since before `before` (their mail never went): forgotten; returns how many. */
export async function forgetStaleErasureNotices(scope: SystemScope, before: Date): Promise<number> {
  const rows = await withScope(scope, (db) =>
    db
      .delete(erasureNotices)
      .where(lt(erasureNotices.createdAt, before))
      .returning({ id: erasureNotices.requestId }),
  );
  return rows.length;
}

/** The ready receipt photos of a user's visits (erasure deletes their files after its commit). */
export async function readyReceiptPhotosOfUser(
  scope: SystemScope,
  userId: string,
): Promise<SweepRow[]> {
  return withScope(scope, (db) =>
    db
      .select({
        id: uploads.id,
        shopId: uploads.shopId,
        ownerUserId: uploads.ownerUserId,
        purpose: uploads.purpose,
        status: uploads.status,
        variants: uploads.variants,
      })
      .from(uploads)
      .where(
        and(
          eq(uploads.status, "ready"),
          inArray(
            uploads.id,
            db
              .select({ id: sql<string>`${receipts.photoUploadId}` })
              .from(receipts)
              .where(
                inArray(
                  receipts.membershipId,
                  db
                    .select({ id: memberships.id })
                    .from(memberships)
                    .where(eq(memberships.userId, userId)),
                ),
              ),
          ),
        ),
      ),
  );
}

/**
 * P4-01 step F: every ready listing photo the user owns (the erasure trigger released them; this also takes a photo
 * the image job finished in the erasure's shadow). The erasure job deletes their private and public files.
 */
export async function readyListingPhotosOfUser(
  scope: SystemScope,
  userId: string,
): Promise<SweepRow[]> {
  return withScope(scope, (db) =>
    db
      .select({
        id: uploads.id,
        shopId: uploads.shopId,
        ownerUserId: uploads.ownerUserId,
        purpose: uploads.purpose,
        status: uploads.status,
        variants: uploads.variants,
      })
      .from(uploads)
      .where(
        and(
          eq(uploads.ownerUserId, userId),
          sql`${uploads.purpose}::text = 'listing'`,
          eq(uploads.status, "ready"),
        ),
      ),
  );
}
