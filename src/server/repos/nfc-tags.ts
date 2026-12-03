import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { AdminScope, PublicScope, ShopScope, ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { adminTasks, nfcTags } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { withScope } from "./_base";

/**
 * NFC tags (P1-01, PRODUCT §3, §14). Admin owner/support issue and replace them (RLS: nfc_tags_admin_write);
 * the action calling these writes the audit row in the same transaction.
 */
const TAG_UID = /^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/;

/** Hardware UID as stored (upper-case hex, 4/7/10 bytes), accepting `04:A2:…` or spaces; null if it can't be one. */
export function normaliseTagUid(input: string): string | null {
  if (input.length > 64) return null;
  const uid = input.replace(/[\s:-]/g, "").toUpperCase();
  return TAG_UID.test(uid) ? uid : null;
}

function uidOrThrow(input: string): string {
  const uid = normaliseTagUid(input);
  if (!uid) throw new AppError("VALIDATION", "That isn't an NFC tag ID.");
  return uid;
}

/** admin-scope: an audited admin write of one shop's tag, never a read of other shops' rows. */
export async function registerNfcTag(
  scope: AdminScope,
  input: { shopId: string; tagUid: string },
  tx?: Transaction,
): Promise<{ id: string }> {
  const tagUid = uidOrThrow(input.tagUid);
  const [row] = await withScope(
    scope,
    (q) => q.insert(nfcTags).values({ shopId: input.shopId, tagUid }).returning({ id: nfcTags.id }),
    tx,
  );
  if (!row) throw new AppError("FORBIDDEN");
  return row;
}

/**
 * Replaces a tag with a new one for the same shop. The old tag, and every tag it had replaced earlier, now
 * point straight at the new tag, so a scan of any old tag's record leads to the current one in one hop (the
 * deferred `nfc_tags_one_hop` trigger checks this at commit). Runs in a savepoint of the caller's transaction.
 * admin-scope: an audited admin write of one shop's tags. The old tag is looked up by its ID alone (an admin may
 * replace any shop's tag), and the shop the write touches is the one that tag belongs to; no other shop's rows
 * are read or written.
 */
export async function replaceNfcTag(
  scope: AdminScope,
  input: { tagId: string; newTagUid: string },
  tx?: Transaction,
): Promise<{ id: string }> {
  const tagUid = uidOrThrow(input.newTagUid);
  return withScope(
    scope,
    (q) =>
      q.transaction(async (sp) => {
        const [old] = await sp
          .select({ id: nfcTags.id, shopId: nfcTags.shopId, status: nfcTags.status })
          .from(nfcTags)
          .where(eq(nfcTags.id, input.tagId))
          .for("update");
        if (!old) throw new AppError("NOT_FOUND");
        if (old.status === "replaced")
          throw new AppError("CONFLICT", "That tag has already been replaced.");
        const [created] = await sp
          .insert(nfcTags)
          .values({ shopId: old.shopId, tagUid })
          .returning({ id: nfcTags.id });
        if (!created) throw new AppError("FORBIDDEN");
        await sp
          .update(nfcTags)
          .set({ replacedBy: created.id })
          .where(eq(nfcTags.replacedBy, old.id));
        await sp
          .update(nfcTags)
          .set({ status: "replaced", replacedBy: created.id })
          .where(eq(nfcTags.id, old.id));
        return created;
      }),
    tx,
  );
}

// ---------------------------------------------------------------- the shop's own view (P2-06)

export type ShopTagStatus = "active" | "replacement_requested" | "replacement_sent";
export type ShopTag = {
  id: string;
  /** Hardware UID, or null for a batch tag nobody has recorded (P2-14). */
  tagUid: string | null;
  /** P2-14: the ID in the tag's URL. */
  publicId: string;
  status: ShopTagStatus;
  /** UK date (YYYY-MM-DD) of the last landing that arrived with `src=nfc`, or null. */
  lastArrivalOn: string | null;
  createdAt: Date;
};

/** P2-14: tags at the counter. `generated`/`shipped` spares haven't reached it; `replaced` ones are history. */
const IN_SERVICE = ["active", "replacement_requested", "replacement_sent"] as const;
const isInService = (s: string): s is ShopTagStatus =>
  (IN_SERVICE as readonly string[]).includes(s);

/** The shop's tags in service (spares and replaced ones aren't), oldest first. RLS: the shop's active team. */
export async function readShopTags(scope: ShopReadScope, tx?: Transaction): Promise<ShopTag[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: nfcTags.id,
          tagUid: nfcTags.tagUid,
          publicId: nfcTags.publicId,
          status: nfcTags.status,
          lastArrivalOn: nfcTags.lastArrivalOn,
          createdAt: nfcTags.createdAt,
        })
        .from(nfcTags)
        .where(and(eq(nfcTags.shopId, scope.shopId), inArray(nfcTags.status, IN_SERVICE)))
        .orderBy(asc(nfcTags.createdAt), asc(nfcTags.id)),
    tx,
  );
  return rows.flatMap((r) => {
    const status = r.status;
    return isInService(status) ? [{ ...r, status }] : [];
  });
}

/**
 * Moves one of the shop's active tags to `replacement_requested`; true if this call did it. Owner only (RLS
 * nfc_tags_owner_request + nfc_tags_shop_guard). Concurrent requests serialise on the row: the second finds it
 * no longer active.
 */
export async function markReplacementRequested(
  scope: ShopScope,
  tagId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(nfcTags)
        .set({ status: "replacement_requested" })
        .where(
          and(
            eq(nfcTags.id, tagId),
            eq(nfcTags.shopId, scope.shopId),
            eq(nfcTags.status, "active"),
          ),
        )
        .returning({ id: nfcTags.id }),
    tx,
  );
  return rows.length === 1;
}

/** Opens the tag's replacement task; false if one is already open (`admin_tasks_open_tag_uq`). */
export async function openReplacementTask(
  scope: ShopScope,
  tagId: string,
  tx: Transaction,
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(adminTasks)
        .values({
          kind: "nfc_replacement",
          shopId: scope.shopId,
          nfcTagId: tagId,
          requestedBy: scope.userId,
        })
        .onConflictDoNothing({
          target: adminTasks.nfcTagId,
          where: sql`${adminTasks.status} = 'open' AND ${adminTasks.kind} = 'nfc_replacement'`,
        })
        .returning({ id: adminTasks.id }),
    tx,
  );
  return row?.id ?? null;
}

/**
 * Stamps today's UK date on the shop's current tags (drizzle/0048 `record_nfc_arrival`, the one write a visitor's
 * request makes); returns how many tags changed (0 when already stamped today or the shop has no tag).
 */
export async function recordNfcArrival(scope: PublicScope, shopId: string): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(sql`SELECT public.record_nfc_arrival(${shopId}::uuid) AS n`),
  );
  return rows[0]?.n ?? 0;
}

/**
 * P2-14: the shop code behind a tag URL `/t/<publicId>` (drizzle/0059 `resolve_nfc_tag`, definer: the visitor
 * can't read tags), or null for an unknown ID or a shop not yet activated. A replaced tag still resolves: a tag
 * never changes shop (`nfc_tags_fixed`).
 */
export async function resolveTagShopCode(
  scope: PublicScope,
  publicId: string,
): Promise<string | null> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ code: string | null }>(sql`SELECT public.resolve_nfc_tag(${publicId}) AS code`),
  );
  return rows[0]?.code ?? null;
}
