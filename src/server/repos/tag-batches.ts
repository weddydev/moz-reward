import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { ShopCode, ShopId } from "@/lib/brand";
import { tagLabel } from "@/lib/nfc-tag";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { adminTasks, nfcTagBatches, nfcTags, shops, users } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { withScope } from "./_base";

/**
 * NFC tag batches (P2-14, docs/phases/P2-14-plan.md §3). Admin owner/support only (RLS nfc_tag_batches_*,
 * nfc_tags_admin_write). Reads for the page run inside the service's `adminRead` (audited); writes run in the
 * calling action's transaction, which writes the audit row.
 */

export type BatchShop = { id: string; shopCode: ShopCode; name: string; status: string };

/** The shops behind typed shop codes (any status; the service refuses pending and closed ones). */
// admin-scope: inside the audited batch write, reads only the shops whose codes the admin typed.
export async function shopsByCodes(
  scope: AdminScope,
  tx: Transaction,
  codes: readonly ShopCode[],
): Promise<BatchShop[]> {
  if (codes.length === 0) return [];
  return withScope(
    scope,
    (q) =>
      q
        .select({ id: shops.id, shopCode: shops.shopCode, name: shops.name, status: shops.status })
        .from(shops)
        .where(inArray(shops.shopCode, [...codes])),
    tx,
  );
}

/** admin-scope: an audited admin write of a new batch row (generating), not a read of other shops' rows. */
export async function insertBatch(
  scope: AdminScope,
  tx: Transaction,
  input: { shopIds: string[]; tagsPerShop: number },
): Promise<string> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(nfcTagBatches)
        .values({ shopIds: input.shopIds, tagsPerShop: input.tagsPerShop, createdBy: scope.userId })
        .returning({ id: nfcTagBatches.id }),
    tx,
  );
  if (!row) throw new AppError("FORBIDDEN");
  return row.id;
}

export type BatchRow = typeof nfcTagBatches.$inferSelect;

/**
 * The batch, locked for the job's transaction (a second run of the same job waits, then sees the tags).
 * admin-scope: the producing admin's job reads the one batch it renders.
 */
export async function lockBatch(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
): Promise<BatchRow | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select().from(nfcTagBatches).where(eq(nfcTagBatches.id, batchId)).for("update"),
    tx,
  );
  return row ?? null;
}

/**
 * The batch, read without a lock (P2-16): the sheet download only looks at its status and key, so it never waits
 * behind a job that holds the row.
 * admin-scope: an admin owner/support reads the one batch whose sheet they download.
 */
export async function readBatch(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
): Promise<BatchRow | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select().from(nfcTagBatches).where(eq(nfcTagBatches.id, batchId)),
    tx,
  );
  return row ?? null;
}

/** admin-scope: the producing admin's job counts the tags of the one batch it renders. */
export async function countBatchTags(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: sql<number>`count(*)::int` })
        .from(nfcTags)
        .where(eq(nfcTags.batchId, batchId)),
    tx,
  );
  return row?.n ?? 0;
}

/** admin-scope: the producing admin's job writes the one batch's tags (all in its transaction). */
export async function insertBatchTags(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
  tags: { shopId: string; publicId: string }[],
): Promise<void> {
  if (tags.length === 0) return;
  await withScope(
    scope,
    (q) =>
      q.insert(nfcTags).values(tags.map((t) => ({ ...t, batchId, status: "generated" as const }))),
    tx,
  );
}

export type SheetRow = { publicId: string; shopId: string; shopName: string; shopCode: string };

/** The batch's tags for its sheet, shop by shop in the batch's order, then by when they were made. */
// admin-scope: the producing admin's job reads the one batch it renders (the job audits writing its tags).
export async function batchSheetRows(
  scope: AdminScope,
  tx: Transaction,
  batch: Pick<BatchRow, "id" | "shopIds">,
): Promise<SheetRow[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({
          publicId: nfcTags.publicId,
          shopId: nfcTags.shopId,
          shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          shopCode: shops.shopCode,
        })
        .from(nfcTags)
        .innerJoin(shops, eq(shops.id, nfcTags.shopId))
        .where(eq(nfcTags.batchId, batch.id))
        .orderBy(asc(nfcTags.createdAt), asc(nfcTags.publicId)),
    tx,
  );
  const order = new Map(batch.shopIds.map((id, i) => [id, i]));
  return rows.sort((a, b) => (order.get(a.shopId) ?? 0) - (order.get(b.shopId) ?? 0));
}

/** admin-scope: the producing admin's job marks its one batch ready (guard: generating → ready, with its sheet). */
export async function markBatchReady(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
  sheetKey: string,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(nfcTagBatches)
        .set({ status: "ready", sheetKey, readyAt: sql`now()` })
        .where(and(eq(nfcTagBatches.id, batchId), eq(nfcTagBatches.status, "generating")))
        .returning({ id: nfcTagBatches.id }),
    tx,
  );
  return rows.length === 1;
}

/**
 * "Regenerate" (P2-16, P2-C close code review L1): a batch still generating `olderThanMin` minutes after it was made
 * or last regenerated gets the calling admin as its producer (`created_by`); the caller writes the new job and the
 * audit row in the same transaction. False when the batch isn't stuck (ready, or touched too recently). The
 * database guard (0106) allows this change only to the admin making it, only after 10 minutes.
 * admin-scope: an audited admin write of the one batch the admin regenerates, not a read of other shops' rows.
 */
export async function takeOverStuckBatch(
  scope: AdminScope,
  tx: Transaction,
  batchId: string,
  olderThanMin: number,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(nfcTagBatches)
        .set({ createdBy: scope.userId })
        .where(
          and(
            eq(nfcTagBatches.id, batchId),
            eq(nfcTagBatches.status, "generating"),
            sql`${nfcTagBatches.updatedAt} <= now() - make_interval(mins => ${olderThanMin})`,
          ),
        )
        .returning({ id: nfcTagBatches.id }),
    tx,
  );
  return rows.length === 1;
}

export type BatchStatus = { id: string; status: "generating" | "ready"; readyAt: Date | null };

/**
 * The page's status poll (P2-16, P2-C close code review L2): id, status and ready time of the given batches, nothing
 * else (no shops, codes, names or counts). Unaudited by design (DECISIONS 6 Dec "P2-16 K: batch status read").
 * admin-scope: operational metadata of at most 20 batches (no shop data), under the owner/support RLS policy.
 */
export async function readBatchStatuses(
  scope: AdminScope,
  batchIds: readonly string[],
): Promise<BatchStatus[]> {
  if (batchIds.length === 0) return [];
  return withScope(scope, (q) =>
    q
      .select({
        id: nfcTagBatches.id,
        status: nfcTagBatches.status,
        readyAt: nfcTagBatches.readyAt,
      })
      .from(nfcTagBatches)
      .where(inArray(nfcTagBatches.id, [...batchIds])),
  );
}

export type BatchSummary = {
  id: string;
  status: "generating" | "ready";
  shopCount: number;
  tagsPerShop: number;
  createdAt: Date;
  /** When it was made or last regenerated (P2-16: a batch generating 10 minutes after this is stuck). */
  updatedAt: Date;
  readyAt: Date | null;
  createdByName: string | null;
  /** Tag counts by status (the batch's own tags; replaced and in-service tags count where they are now). */
  counts: Record<string, number>;
  /** The batch's shops in its order (code and name), for the list and the per-shop actions. */
  shops: { id: string; shopCode: string; name: string }[];
};

/** The latest batches, newest first, with their tag counts. Runs inside the service's adminRead. */
// admin-scope: runs inside the service's adminRead (one audited read of the QR & NFC page).
export async function listBatches(
  scope: AdminScope,
  tx: Transaction,
  limit: number,
): Promise<BatchSummary[]> {
  const batches = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: nfcTagBatches.id,
          status: nfcTagBatches.status,
          shopIds: nfcTagBatches.shopIds,
          tagsPerShop: nfcTagBatches.tagsPerShop,
          createdAt: nfcTagBatches.createdAt,
          updatedAt: nfcTagBatches.updatedAt,
          readyAt: nfcTagBatches.readyAt,
          createdByName: users.name,
        })
        .from(nfcTagBatches)
        .leftJoin(users, eq(users.id, nfcTagBatches.createdBy))
        .orderBy(desc(nfcTagBatches.createdAt), desc(nfcTagBatches.id))
        .limit(limit),
    tx,
  );
  if (batches.length === 0) return [];
  const ids = batches.map((b) => b.id);
  const [counts, shopRows] = await Promise.all([
    withScope(
      scope,
      (q) =>
        q
          .select({
            batchId: nfcTags.batchId,
            status: nfcTags.status,
            n: sql<number>`count(*)::int`,
          })
          .from(nfcTags)
          .where(inArray(nfcTags.batchId, ids))
          .groupBy(nfcTags.batchId, nfcTags.status),
      tx,
    ),
    withScope(
      scope,
      (q) =>
        q
          .select({
            id: shops.id,
            shopCode: shops.shopCode,
            name: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          })
          .from(shops)
          .where(inArray(shops.id, [...new Set(batches.flatMap((b) => b.shopIds))] as ShopId[])),
      tx,
    ),
  ]);
  const shopById = new Map<string, (typeof shopRows)[number]>(shopRows.map((s) => [s.id, s]));
  return batches.map(({ shopIds, ...b }) => ({
    ...b,
    shopCount: shopIds.length,
    counts: Object.fromEntries(
      counts.filter((c) => c.batchId === b.id).map((c) => [c.status, c.n]),
    ),
    shops: shopIds.flatMap((id) => {
      const s = shopById.get(id);
      return s ? [s] : [];
    }),
  }));
}

export type MarkTarget = "shipped" | "active";
const FROM: Record<MarkTarget, ("generated" | "shipped")[]> = {
  shipped: ["generated"],
  active: ["generated", "shipped"],
};

/**
 * Moves a batch's tags (or one shop's tags of it) on: `generated → shipped`, or `generated | shipped → active`.
 * Only tags in an expected state move (a tag already active, or in a replacement, is left alone); returns how
 * many moved. admin-scope: an audited admin write of one batch's tags.
 */
export async function markBatchTags(
  scope: AdminScope,
  tx: Transaction,
  input: { batchId: string; shopId: string | null; to: MarkTarget },
): Promise<number> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(nfcTags)
        .set({ status: input.to })
        .where(
          and(
            eq(nfcTags.batchId, input.batchId),
            input.shopId ? eq(nfcTags.shopId, input.shopId) : undefined,
            inArray(nfcTags.status, FROM[input.to]),
            // P2-C close M2: a spare already sent for an open replacement request moves only with it.
            sql`NOT EXISTS (SELECT 1 FROM ${adminTasks} a
                             WHERE a.replacement_tag_id = ${nfcTags.id} AND a.status = 'open')`,
          ),
        )
        .returning({ id: nfcTags.id }),
    tx,
  );
  return rows.length;
}

/** Labels (hardware UID, else tag ID) of the given tags, by id. Runs inside the service's adminRead. */
// admin-scope: runs inside the service's adminRead (one audited read of the QR & NFC page).
export async function readTagLabels(
  scope: AdminScope,
  tx: Transaction,
  tagIds: string[],
): Promise<Map<string, string>> {
  if (tagIds.length === 0) return new Map();
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ id: nfcTags.id, tagUid: nfcTags.tagUid, publicId: nfcTags.publicId })
        .from(nfcTags)
        .where(inArray(nfcTags.id, tagIds)),
    tx,
  );
  return new Map(rows.map((r) => [r.id, tagLabel(r)]));
}
