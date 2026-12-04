import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import {
  privateStorage,
  type StorageProvider,
  storage as publicStorage,
} from "@/server/integrations/storage";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { deleteReceiptsAndArchive, shopsDueForArchive } from "@/server/repos/shop-archive";
import { audit } from "@/server/services/audit";
import { invalidateShopLanding } from "@/server/services/shop-landing";

/**
 * Removing a shop's files (C-99, COMPLIANCE §2.6) and archiving closed shops (P2-12, PRODUCT §15). Storage first,
 * then rows: a storage failure leaves the rows (and the shop due), so the next run tries again and nothing is left
 * behind without a row pointing at it. Invoice and credit-note PDFs are never touched (6-year tax retention).
 */

export type ShopStorage = { private: StorageProvider; public: StorageProvider };
const DEFAULT_STORAGE: ShopStorage = { private: privateStorage, public: publicStorage };

/** Every prefix that holds one shop's files, per bucket (each ends in `/`, two levels deep). */
export function shopFilePrefixes(shopId: string): { private: string[]; public: string[] } {
  return {
    private: [
      `receipts/${shopId}/`,
      `receipt-photos/${shopId}/`,
      `incoming/${shopId}/`,
      `kits/${shopId}/`,
      // Staff CSV exports (P2-03): the 24 h sweep reads rows, so a file whose row a cascade removed goes here.
      `exports/${shopId}/`,
    ],
    public: [`public/shops/${shopId}/`],
  };
}

export class ShopFilesRemain extends Error {
  constructor(readonly shopId: string) {
    super(`files remain under a removed shop's prefixes: ${shopId}`);
    this.name = "ShopFilesRemain";
  }
}

/**
 * Deletes everything under the shop's prefixes, then lists each prefix again: anything still there (a write that
 * raced the delete) throws, so the caller keeps the rows and retries later. Returns the objects deleted.
 */
export async function removeShopFiles(
  shopId: string,
  buckets: ShopStorage = DEFAULT_STORAGE,
): Promise<number> {
  const prefixes = shopFilePrefixes(shopId);
  let deleted = 0;
  for (const p of prefixes.private) deleted += await buckets.private.deletePrefix(p);
  for (const p of prefixes.public) deleted += await buckets.public.deletePrefix(p);
  for (const p of prefixes.private)
    if ((await buckets.private.list(p, 1)).length > 0) throw new ShopFilesRemain(shopId);
  for (const p of prefixes.public)
    if ((await buckets.public.list(p, 1)).length > 0) throw new ShopFilesRemain(shopId);
  return deleted;
}

/** Shops archived per run: a backlog finishes over the next nights. */
export const ARCHIVE_BATCH = 50;

/**
 * `scheduled:shops-archive` (daily 03:30 UK): for each closed shop whose 30 redeem days are over, removes its
 * files, then (one transaction) its receipt rows, the `archived_at` stamp and a `shop.archive` audit row. A shop
 * whose storage fails stays due and is counted in `failed`; the run goes on with the next one. Idempotent.
 */
export async function runShopsArchive(
  scope: SystemScope,
  now: Date = new Date(),
  buckets: ShopStorage = DEFAULT_STORAGE,
): Promise<{ archived: number; failed: number; receipts: number; files: number }> {
  const due = await transaction(scope, (tx) =>
    shopsDueForArchive(scope, tx, { now, limit: ARCHIVE_BATCH }),
  );
  const result = { archived: 0, failed: 0, receipts: 0, files: 0 };
  for (const shopId of due) {
    try {
      const files = await removeShopFiles(shopId, buckets);
      const done = await transaction(scope, async (tx) => {
        const out = await deleteReceiptsAndArchive(scope, tx, shopId);
        if (out) {
          await audit(tx, {
            actor: scope,
            action: "shop.archive",
            entity: "shop",
            entityId: shopId,
            meta: { receipts: out.receipts, files },
          });
        }
        return out;
      });
      if (done) {
        await invalidateShopLanding(done.shopCode);
        result.archived += 1;
        result.receipts += done.receipts;
        result.files += files;
      }
    } catch (err) {
      result.failed += 1;
      log().warn({ err, shopId }, "shop archive: left for the next run");
    }
  }
  return result;
}
