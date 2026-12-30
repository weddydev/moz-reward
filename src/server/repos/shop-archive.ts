import "server-only";
import { and, asc, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { parseShopId, type ShopId } from "@/lib/brand";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { shopTaxNumbers } from "@/server/db/schema/billing";
import { shops } from "@/server/db/schema/core";
import { receipts } from "@/server/db/schema/ledger";
import { withScope } from "./_base";

/**
 * Closed-shop archiving (P2-12, PRODUCT §15 "archived after 30 days"; C-99, COMPLIANCE §2.6 receipts row). The
 * worker (system scope) only: `receipts_delete_guard` and `shops_status_guard` (0059) refuse the delete and the
 * stamp before the shop's 30 redeem days are over.
 */

/** Closed shops whose 30 redeem days are over and that aren't archived yet, oldest closure first. */
export async function shopsDueForArchive(
  scope: SystemScope,
  tx: Transaction,
  q: { now: Date; limit: number },
): Promise<ShopId[]> {
  const rows = await withScope(
    scope,
    (db) =>
      db
        .select({ id: shops.id })
        .from(shops)
        .where(
          and(
            eq(shops.status, "closed"),
            isNull(shops.archivedAt),
            isNotNull(shops.closedAt),
            lte(shops.closedAt, sql`${q.now.toISOString()}::timestamptz - interval '30 days'`),
          ),
        )
        .orderBy(asc(shops.closedAt))
        .limit(q.limit),
    tx,
  );
  return rows.map((r) => r.id);
}

/**
 * After the shop's files are gone: its receipt rows and its saved tax number (IC-5; the one printed on an invoice stays
 * with the invoice), then the archive stamp, in one transaction. The stamp is
 * conditional (`archived_at IS NULL`), so a second run archives nothing twice. Returns null when the shop was
 * no longer due (archived by a parallel run, or not closed).
 */
export async function deleteReceiptsAndArchive(
  scope: SystemScope,
  tx: Transaction,
  shopId: ShopId,
): Promise<{ receipts: number; shopCode: string } | null> {
  return withScope(
    scope,
    async (db) => {
      // The shop's row first: a tax number being saved holds it (its foreign key), so it
      // is deleted too. One that comes later waits here and is refused (`saveShopTaxNumber`).
      await db.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId)).for("update");
      const removed = await db
        .delete(receipts)
        .where(eq(receipts.shopId, shopId))
        .returning({ id: receipts.id });
      await db.delete(shopTaxNumbers).where(eq(shopTaxNumbers.shopId, shopId));
      const [stamped] = await db
        .update(shops)
        .set({ archivedAt: sql`now()` })
        .where(and(eq(shops.id, shopId), eq(shops.status, "closed"), isNull(shops.archivedAt)))
        .returning({ shopCode: shops.shopCode });
      return stamped ? { receipts: removed.length, shopCode: String(stamped.shopCode) } : null;
    },
    tx,
  );
}

/**
 * Whether a shop's files may no longer be written (the PDF and image jobs ask first, so nothing is put back
 * after the archive job removed it): archived, or closed with its 30 days over (`kind: "past-closure"`), or
 * closed at all (`kind: "closed"`).
 */
export async function shopFilesRefused(
  scope: SystemScope,
  tx: Transaction,
  q: { shopId: string; kind: "closed" | "past-closure" },
): Promise<boolean> {
  const shopId = parseShopId(q.shopId);
  if (!shopId) return true; // not a shop id: write nothing
  const [row] = await withScope(
    scope,
    (db) =>
      db
        .select({ id: shops.id })
        .from(shops)
        .where(
          and(
            eq(shops.id, shopId),
            q.kind === "closed"
              ? or(eq(shops.status, "closed"), isNotNull(shops.archivedAt))
              : or(
                  isNotNull(shops.archivedAt),
                  and(
                    eq(shops.status, "closed"),
                    lte(shops.closedAt, sql`now() - interval '30 days'`),
                  ),
                ),
          ),
        )
        .limit(1),
    tx,
  );
  return row !== undefined;
}
