import "server-only";
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import {
  isVariantKeyOf,
  type UploadContentType,
  type UploadPurpose,
  type UploadStatus,
  type UploadVariant,
} from "@/lib/uploads";
import type { CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  accountBlocks,
  listingPhotos,
  listings,
  marketplaceSuspensions,
  receipts,
  shopGallery,
  shops,
  uploads,
  users,
} from "@/server/db/schema";
import { publicImageUrl } from "@/server/images/cdn";
import { poolFor, withScope } from "./_base";

/**
 * Uploads (P2-05, migration 0044). The web side (moz_app, RLS: the shop's owner for every purpose, staff for
 * receipt photos) issues rows, marks them submitted, reads their state and attaches a receipt photo; the worker
 * (moz_worker) processes, publishes, discards and expires them. The incoming key is always derived from the row.
 */

export type UploadRecord = {
  id: string;
  /** Null only for a customer's `listing` photo (P4-01), which has `ownerUserId` instead (DB CHECK). */
  shopId: string | null;
  ownerUserId: string | null;
  requestedBy: string | null;
  purpose: UploadPurpose;
  contentType: UploadContentType;
  size: number;
  status: UploadStatus;
  expiresAt: Date;
  etag: string | null;
  submittedAt: Date | null;
  processedAt: Date | null;
  variants: UploadVariant[] | null;
  reason: string | null;
  attachedAt: Date | null;
  releasedAt: Date | null;
  /** P3-04: a rendered banner's spec (unparsed: the job validates it again). */
  renderSpec: unknown;
};

const RECORD = {
  id: uploads.id,
  shopId: uploads.shopId,
  ownerUserId: uploads.ownerUserId,
  requestedBy: uploads.requestedBy,
  purpose: uploads.purpose,
  contentType: sql<UploadContentType>`${uploads.contentType}`,
  size: uploads.size,
  status: uploads.status,
  expiresAt: uploads.expiresAt,
  etag: uploads.etag,
  submittedAt: uploads.submittedAt,
  processedAt: uploads.processedAt,
  variants: uploads.variants,
  reason: uploads.reason,
  attachedAt: uploads.attachedAt,
  releasedAt: uploads.releasedAt,
  renderSpec: uploads.renderSpec,
};

/** No offer names this upload as its banner (drafts and ended offers count as naming it). */
const noOfferNames = sql`NOT EXISTS (SELECT 1 FROM offers o WHERE o.banner_upload_id = ${uploads.id})`;

const OPEN: UploadStatus[] = ["issued", "submitted"];
const LOOSE: UploadStatus[] = ["issued", "submitted", "ready"];

/**
 * P3-04 (step C review M1): the shop's offer banners (renders and own uploads) made at or after `since` that no
 * offer names (never saved, replaced, or their draft deleted) and that still hold, or may still hold, files (issued, submitted or ready). Renders are ready
 * within seconds, so the open-upload count alone never caps them.
 */
export async function countLooseBanners(
  scope: ShopScope,
  since: Date,
  tx: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: count() })
        .from(uploads)
        .where(
          and(
            eq(uploads.shopId, scope.shopId),
            sql`${uploads.purpose}::text = 'offer_banner'`,
            inArray(uploads.status, LOOSE),
            noOfferNames,
            gte(uploads.createdAt, since),
          ),
        ),
    tx,
  );
  return row?.n ?? 0;
}

// ── Web side (the scoped shop's team, or a customer's own listing photos; RLS) ─────────────────────────────

/** Who uploads from the browser: a shop's team (the shop's files) or a customer (their listing photos, P4-01). */
export type UploaderScope = ShopScope | CustomerScope;

/**
 * The uploader's own rows: the scoped shop's, or (P4-01) the customer's `listing` uploads, which have no shop. RLS
 * (0044, 0122 `uploads_owner_*`) says the same; this keeps every query explicit.
 */
const ownedBy = (scope: UploaderScope) =>
  scope.kind === "shop"
    ? eq(uploads.shopId, scope.shopId)
    : and(
        isNull(uploads.shopId),
        eq(uploads.ownerUserId, scope.userId),
        sql`${uploads.purpose}::text = 'listing'`,
      );

/** The uploader's uploads still on their way (issued or submitted), created at or after `since`. */
export async function countOpenUploads(
  scope: UploaderScope,
  since: Date,
  tx: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: count() })
        .from(uploads)
        .where(and(ownedBy(scope), inArray(uploads.status, OPEN), gte(uploads.createdAt, since))),
    tx,
  );
  return row?.n ?? 0;
}

/**
 * One upload start at a time per shop, until the transaction ends: taken before the limits are counted, so two
 * requests at once can't both take the last place. An advisory lock, not the shop's row, which every award's insert
 * needs; other shops never wait.
 */
export async function lockUploadStarts(scope: ShopScope, tx: Transaction): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`uploads_open:${scope.shopId}`}, 0))`,
      ),
    tx,
  );
}

/**
 * Gallery places taken: rows in the gallery, plus gallery uploads still on their way or ready but not yet placed
 * (each will take a place when the job finishes). The owner reads both (RLS).
 */
export async function countGalleryPlaces(scope: ShopScope, tx: Transaction): Promise<number> {
  const [placed] = await withScope(
    scope,
    (q) => q.select({ n: count() }).from(shopGallery).where(eq(shopGallery.shopId, scope.shopId)),
    tx,
  );
  const [coming] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: count() })
        .from(uploads)
        .where(
          and(
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "gallery"),
            or(
              inArray(uploads.status, OPEN),
              and(eq(uploads.status, "ready"), isNull(uploads.attachedAt)),
            ),
            // An issued upload nobody finished stops counting once its URL is dead.
            or(
              eq(uploads.status, "submitted"),
              eq(uploads.status, "ready"),
              sql`${uploads.expiresAt} > now()`,
            ),
          ),
        ),
    tx,
  );
  return (placed?.n ?? 0) + (coming?.n ?? 0);
}

/**
 * A fresh upload in the caller's name; its URL lives `ttlSec` from the database's clock (guard: ≤ 10 min). A shop's
 * belongs to the shop; a customer's (purpose `listing` only, CHECK `uploads_owner_shape`) to the customer.
 */
export async function insertIssuedUpload(
  scope: UploaderScope,
  row: {
    id: string;
    purpose: UploadPurpose;
    contentType: UploadContentType;
    size: number;
    /** P3-04: a banner render's spec (set once, here). */
    renderSpec?: Record<string, unknown>;
  },
  ttlSec: number,
  tx: Transaction,
): Promise<{ expiresAt: Date }> {
  const [made] = await withScope(
    scope,
    (q) =>
      q
        .insert(uploads)
        .values({
          ...row,
          shopId: scope.kind === "shop" ? scope.shopId : null,
          ownerUserId: scope.kind === "customer" ? scope.userId : null,
          requestedBy: scope.userId,
          expiresAt: sql`now() + make_interval(secs => ${ttlSec})`,
        })
        .returning({ expiresAt: uploads.expiresAt }),
    tx,
  );
  if (!made) throw new Error("upload insert returned no row");
  return made;
}

/** One of the uploader's uploads the caller may see (staff: receipt photos only), or null. */
export async function readUpload(
  scope: UploaderScope,
  id: string,
  tx?: Transaction,
): Promise<UploadRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(uploads)
        .where(and(eq(uploads.id, id), ownedBy(scope)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** C-96: the photo attached to one of the shop's receipts (the team's receipt view), or null. */
export async function readTeamReceiptPhoto(
  scope: ShopScope,
  receiptId: string,
): Promise<UploadRecord | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select(RECORD)
      .from(receipts)
      .innerJoin(
        uploads,
        and(eq(uploads.id, receipts.photoUploadId), eq(uploads.shopId, receipts.shopId)),
      )
      .where(
        and(
          eq(receipts.id, receiptId),
          eq(receipts.shopId, scope.shopId),
          eq(uploads.purpose, "receipt"),
        ),
      )
      .limit(1),
  );
  return row ?? null;
}

/**
 * issued → submitted with the incoming object's ETag (the job reads exactly that object). Conditional, so two
 * submits race to one winner; the guard (0044) also refuses it past an hour after the URL expired.
 */
export async function markSubmitted(
  scope: UploaderScope,
  id: string,
  etag: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(uploads)
        .set({ status: "submitted", etag, submittedAt: sql`now()` })
        .where(
          and(
            eq(uploads.id, id),
            ownedBy(scope),
            eq(uploads.requestedBy, scope.userId),
            eq(uploads.status, "issued"),
            sql`now() < ${uploads.expiresAt} + interval '1 hour'`,
          ),
        )
        .returning({ id: uploads.id }),
    tx,
  );
  return rows.length === 1;
}

/**
 * C-96: attaches a receipt photo to the approval running in `tx`: the approver's own upload, never attached before,
 * still being processed or processed within the last 20 hours (as `attachRewardImage`: the sweep deletes
 * never-attached photos after 24 h, so a receipt never names one it is deleting). The receipt then names it; the
 * receipts guard checks the attach happened in the same transaction.
 */
export async function attachReceiptPhoto(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(uploads)
        .set({ attachedAt: sql`now()` })
        .where(
          and(
            eq(uploads.id, id),
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "receipt"),
            eq(uploads.requestedBy, scope.userId),
            or(
              eq(uploads.status, "submitted"),
              and(
                eq(uploads.status, "ready"),
                sql`${uploads.processedAt} > now() - interval '20 hours'`,
              ),
            ),
            isNull(uploads.attachedAt),
          ),
        )
        .returning({ id: uploads.id }),
    tx,
  );
  return rows.length === 1;
}

/**
 * C-61: attaches a fresh reward image to the programme save running in `tx` (ready, never attached or released,
 * processed within the last 20 hours: the sweep removes never-attached images after 24 h). Owner only (RLS); the
 * new version then names it, and the 0047 guard checks the attach. Never released afterwards.
 */
export async function attachRewardImage(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(uploads)
        .set({ attachedAt: sql`now()` })
        .where(
          and(
            eq(uploads.id, id),
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "reward"),
            eq(uploads.status, "ready"),
            isNull(uploads.attachedAt),
            isNull(uploads.releasedAt),
            sql`${uploads.processedAt} > now() - interval '20 hours'`,
          ),
        )
        .returning({ id: uploads.id }),
    tx,
  );
  return rows.length === 1;
}

// ── Worker side (moz_worker) ────────────────────────────────────────────────────────────────────────────────

export async function readUploadForJob(
  scope: SystemScope,
  id: string,
  tx?: Transaction,
): Promise<UploadRecord | null> {
  const [row] = await (tx ?? poolFor(scope))
    .select(RECORD)
    .from(uploads)
    .where(eq(uploads.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * P3-04: a rendered banner's issued row → submitted, with the PNG's size and content hash standing in for the
 * browser's PUT and ETag (the 0044 shape needs both). Conditional, so a retry or the sweep can't double it.
 */
export async function markRenderSubmitted(
  scope: SystemScope,
  id: string,
  png: { size: number; etag: string },
): Promise<boolean> {
  const rows = await poolFor(scope)
    .update(uploads)
    .set({ status: "submitted", size: png.size, etag: png.etag, submittedAt: sql`now()` })
    .where(
      and(eq(uploads.id, id), eq(uploads.status, "issued"), eq(uploads.purpose, "offer_banner")),
    )
    .returning({ id: uploads.id });
  return rows.length === 1;
}

/**
 * P4-01 (plan §9 MUST 8): a customer whose account is gone, erased or blocked by an admin takes no new file; the
 * image job refuses their listing photo before reading it.
 */
export async function uploadOwnerClosed(scope: SystemScope, userId: string): Promise<boolean> {
  const [row] = await poolFor(scope)
    .select({ blockedAt: users.blockedAt, erasedAt: users.erasedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return !row || row.blockedAt !== null || row.erasedAt !== null;
}

/**
 * P4-01 (plan §9 MUST 6): whether each of these listing photos should have a public copy now: a ready, unreleased
 * `listing` upload that a listing names while that listing is `active`, unexpired, and its seller neither blocked nor
 * erased. Unknown ids come back with `published: false` and no variants (nothing to copy, only a copy to remove).
 */
export async function listingPhotoStates(
  scope: SystemScope,
  ids: readonly string[],
): Promise<{ id: string; published: boolean; variants: UploadVariant[] | null }[]> {
  if (ids.length === 0) return [];
  const rows = await poolFor(scope)
    .select({
      id: uploads.id,
      variants: uploads.variants,
      published: sql<boolean>`(${uploads.status} = 'ready' AND ${uploads.releasedAt} IS NULL AND EXISTS (
        SELECT 1 FROM ${listingPhotos} p
          JOIN ${listings} l ON l.id = p.listing_id
          JOIN ${users} s ON s.id = l.seller_id
         WHERE p.upload_id = uploads.id AND l.seller_id = uploads.owner_user_id
           AND l.status = 'active' AND l.expires_at > now()
           AND s.blocked_at IS NULL AND s.erased_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM ${marketplaceSuspensions} m WHERE m.user_id = l.seller_id)))`,
    })
    .from(uploads)
    .where(and(inArray(uploads.id, [...ids]), sql`${uploads.purpose}::text = 'listing'`));
  const found = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => found.get(id) ?? { id, published: false, variants: null });
}

/**
 * P4-01 (security review M2): listing photos whose public copy may outlive what the listing allows without any
 * listing change to write a sync job: an `active` listing whose time ran out since `since`, or one whose seller was
 * admin-blocked since then (an erased seller's photos go with the erasure job), or one whose seller an admin unblocked
 * since then (P4-04, FOLLOWUPS P4-01 H1: the unblock writes no listing change, so its copies come back here). The
 * hourly sweep re-syncs them. Also every listing photo released since then (P5-14): the review account's clean-up
 * (0169 `review_content_clean`) deletes listings in the database, which writes no job; the private files keep their day.
 * `since` is the sweep's watermark (P4-10: its last completed run, so any outage is covered); `deletePrefix` is
 * idempotent, so a repeat costs one list.
 */
export async function listingPhotosToResync(
  scope: SystemScope,
  since: Date,
  now: Date,
): Promise<string[]> {
  const rows = await poolFor(scope).execute<{ id: string }>(
    sql`SELECT DISTINCT p.upload_id AS id
          FROM ${listingPhotos} p
          JOIN ${listings} l ON l.id = p.listing_id
          JOIN ${users} s ON s.id = l.seller_id
         WHERE l.status = 'active'
           AND ((l.expires_at <= ${now.toISOString()}::timestamptz AND l.expires_at > ${since.toISOString()}::timestamptz)
                OR (s.blocked_at IS NOT NULL AND s.blocked_at > ${since.toISOString()}::timestamptz)
                OR EXISTS (SELECT 1 FROM ${accountBlocks} b
                            WHERE b.user_id = l.seller_id AND b.unblocked_at > ${since.toISOString()}::timestamptz))
        UNION
        SELECT u.id FROM ${uploads} u
         WHERE u.purpose = 'listing' AND u.released_at > ${since.toISOString()}::timestamptz
           AND u.released_at <= ${now.toISOString()}::timestamptz`,
  );
  return [...rows].map((r) => r.id);
}

/** Locks the row for the publish step (the sweep and a retry can't both finish it). */
export async function lockUploadForJob(tx: Transaction, id: string): Promise<UploadRecord | null> {
  const [row] = await tx.select(RECORD).from(uploads).where(eq(uploads.id, id)).for("update");
  return row ?? null;
}

/** submitted → ready with its variants (in the publish transaction). */
export async function markReady(
  tx: Transaction,
  id: string,
  variants: UploadVariant[],
  attached: boolean,
): Promise<void> {
  await tx
    .update(uploads)
    .set({
      status: "ready",
      variants,
      processedAt: sql`now()`,
      ...(attached ? { attachedAt: sql`coalesce(${uploads.attachedAt}, now())` } : {}),
    })
    .where(and(eq(uploads.id, id), eq(uploads.status, "submitted")));
}

/** A ready image that lost to a newer one, or was released: its files go with the next sweep. */
export async function markReleased(tx: Transaction, id: string): Promise<void> {
  await tx
    .update(uploads)
    .set({ releasedAt: sql`coalesce(${uploads.releasedAt}, now())` })
    .where(eq(uploads.id, id));
}

/**
 * submitted → rejected (the pipeline refused the file) or failed (retries spent); variants never kept. A banner
 * render (P3-04) may also finish from `issued` (it never had a browser PUT).
 */
export async function markFinishedWithout(
  scope: SystemScope,
  id: string,
  status: "rejected" | "failed",
  reason: string,
  tx?: Transaction,
  from: readonly ("issued" | "submitted")[] = ["submitted"],
): Promise<boolean> {
  const rows = await (tx ?? poolFor(scope))
    .update(uploads)
    .set({ status, reason, processedAt: sql`now()` })
    .where(and(eq(uploads.id, id), inArray(uploads.status, [...from])))
    .returning({ id: uploads.id });
  return rows.length === 1;
}

/** The shop's live logo or cover, locked, with the submit time of the upload behind it. */
export async function lockShopPhoto(
  tx: Transaction,
  shopId: string,
  which: "logo" | "cover",
): Promise<{ uploadId: string | null; submittedAt: Date | null } | null> {
  const column = which === "logo" ? shops.logoUploadId : shops.coverUploadId;
  const [shop] = await tx
    .select({ uploadId: column })
    .from(shops)
    .where(eq(shops.id, shopId as ShopId))
    .for("update");
  if (!shop) return null;
  if (!shop.uploadId) return { uploadId: null, submittedAt: null };
  const [live] = await tx
    .select({ submittedAt: uploads.submittedAt })
    .from(uploads)
    .where(eq(uploads.id, shop.uploadId));
  return { uploadId: shop.uploadId, submittedAt: live?.submittedAt ?? null };
}

/**
 * Puts a processed logo or cover live and returns the shop's code. It takes the storage key, never an address, and
 * only a file the job wrote for this shop's upload `uploadId` (`variantPrefixOf`): the stored `logo_url`/`cover_url`
 * is always one of our own image host (SECURITY §8; the web role can only clear it, `shops_team_guard`). The shop landing page shows these URLs: the
 * caller (images-job.ts) drops the landing cache after its commit (shop-landing.test.ts guard).
 */
export async function setShopPhoto(
  tx: Transaction,
  shopId: string,
  which: "logo" | "cover",
  uploadId: string,
  key: string,
): Promise<string | null> {
  if (!isVariantKeyOf({ id: uploadId, purpose: which, shopId }, key))
    throw new Error(`not a public image key of shop ${shopId}'s upload ${uploadId}: ${key}`);
  const url = publicImageUrl(key);
  const [row] = await tx
    .update(shops)
    .set(
      which === "logo"
        ? { logoUploadId: uploadId, logoUrl: url }
        : { coverUploadId: uploadId, coverUrl: url },
    )
    .where(eq(shops.id, shopId as ShopId))
    .returning({ shopCode: shops.shopCode });
  return row?.shopCode ?? null;
}

/** The lowest free gallery place (0–5), or null when the gallery is full. The shop row is locked first. */
export async function freeGalleryPlace(tx: Transaction, shopId: string): Promise<number | null> {
  await tx
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.id, shopId as ShopId))
    .for("update");
  const taken = await tx
    .select({ position: shopGallery.position })
    .from(shopGallery)
    .where(eq(shopGallery.shopId, shopId))
    .orderBy(asc(shopGallery.position));
  const used = new Set(taken.map((t) => t.position));
  for (let p = 0; p < 6; p++) if (!used.has(p)) return p;
  return null;
}

export async function insertGalleryRow(
  tx: Transaction,
  row: { id: string; shopId: string; uploadId: string; position: number },
): Promise<void> {
  await tx.insert(shopGallery).values(row);
}

// ── Sweep (moz_worker) ──────────────────────────────────────────────────────────────────────────────────────

export type SweepRow = Pick<
  UploadRecord,
  "id" | "shopId" | "ownerUserId" | "purpose" | "status" | "variants"
>;

const SWEEP = {
  id: uploads.id,
  shopId: uploads.shopId,
  ownerUserId: uploads.ownerUserId,
  purpose: uploads.purpose,
  status: uploads.status,
  variants: uploads.variants,
};

/** Issued uploads whose URL died before `before` and were never submitted. */
export async function abandonedUploads(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<SweepRow[]> {
  return poolFor(scope)
    .select(SWEEP)
    .from(uploads)
    .where(and(eq(uploads.status, "issued"), lt(uploads.expiresAt, before)))
    .orderBy(asc(uploads.createdAt))
    .limit(limit);
}

/** Submitted uploads the job never finished (its retries are spent within minutes). */
export async function stalledUploads(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<SweepRow[]> {
  return poolFor(scope)
    .select(SWEEP)
    .from(uploads)
    .where(and(eq(uploads.status, "submitted"), lt(uploads.submittedAt, before)))
    .orderBy(asc(uploads.submittedAt))
    .limit(limit);
}

/**
 * Ready images whose files can go: released before `releasedBefore`, never attached and processed before
 * `unusedBefore` (a reward image never saved into the programme), or receipt photos attached before
 * `retentionBefore` (COMPLIANCE: 12 months).
 */
export async function discardableUploads(
  scope: SystemScope,
  cut: { releasedBefore: Date; unusedBefore: Date; retentionBefore: Date },
  limit: number,
): Promise<(SweepRow & { why: "released" | "unused" | "retention" })[]> {
  return poolFor(scope)
    .select({
      ...SWEEP,
      why: sql<"released" | "unused" | "retention">`CASE
        WHEN ${uploads.releasedAt} IS NOT NULL THEN 'released'
        WHEN ${uploads.attachedAt} IS NULL THEN 'unused'
        ELSE 'retention' END`,
    })
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "ready"),
        or(
          and(
            lt(uploads.releasedAt, cut.releasedBefore),
            // An offer saved as its banner was released keeps the picture.
            or(sql`${uploads.purpose}::text <> 'offer_banner'`, noOfferNames),
          ),
          and(isNull(uploads.attachedAt), lt(uploads.processedAt, cut.unusedBefore)),
          and(eq(uploads.purpose, "receipt"), lt(uploads.attachedAt, cut.retentionBefore)),
        ),
      ),
    )
    .orderBy(asc(uploads.processedAt))
    .limit(limit);
}

/**
 * Offer banners saved before `before` that no offer names any more (replaced, or their draft deleted): released, so
 * no offer can take them again and `discardableUploads` removes them a day later.
 */
export async function releaseUnusedBanners(
  scope: SystemScope,
  before: Date,
  now: Date,
): Promise<void> {
  await poolFor(scope)
    .update(uploads)
    .set({ releasedAt: now })
    .where(
      and(
        sql`${uploads.purpose}::text = 'offer_banner'`,
        eq(uploads.status, "ready"),
        isNull(uploads.releasedAt),
        lt(uploads.attachedAt, before),
        noOfferNames,
      ),
    );
}

/**
 * P4-01 (plan §9 MUST 1) safety net: every unlink releases its listing photo in the same transaction; a `listing`
 * upload attached before `before` that no `listing_photos` row names any more (a missed release) is released here,
 * so `discardableUploads` removes its files a day later. Returns how many.
 */
export async function releaseOrphanListingPhotos(
  scope: SystemScope,
  before: Date,
  now: Date,
): Promise<number> {
  const rows = await poolFor(scope)
    .update(uploads)
    .set({ releasedAt: now })
    .where(
      and(
        sql`${uploads.purpose}::text = 'listing'`,
        eq(uploads.status, "ready"),
        isNull(uploads.releasedAt),
        lt(uploads.attachedAt, before),
        sql`NOT EXISTS (SELECT 1 FROM ${listingPhotos} p WHERE p.upload_id = uploads.id)`,
      ),
    )
    .returning({ id: uploads.id });
  return rows.length;
}

/**
 * P4-01 step F: released listing photos no listing names (a purged or erased seller's, or one an edit took out). A
 * released photo can never be attached again (uploads guard, photo guard), so the retention run deletes their files
 * at once rather than a day later; the hourly sweep's discard stays the safety net.
 */
export async function releasedListingPhotos(
  scope: SystemScope,
  limit: number,
): Promise<SweepRow[]> {
  return poolFor(scope)
    .select(SWEEP)
    .from(uploads)
    .where(
      and(
        sql`${uploads.purpose}::text = 'listing'`,
        eq(uploads.status, "ready"),
        isNotNull(uploads.releasedAt),
        sql`NOT EXISTS (SELECT 1 FROM ${listingPhotos} p WHERE p.upload_id = uploads.id)`,
      ),
    )
    .orderBy(asc(uploads.releasedAt), asc(uploads.id))
    .limit(limit);
}

/**
 * FOLLOWUPS (P3-13 security re-review): `releaseUnusedBanners` can release a banner in the same milliseconds a stale
 * editor saves an offer naming it; publish and End early then refuse a released banner. Ready banners an offer names
 * are given back (worker only: the web's uploads guard never un-releases). Returns how many.
 */
export async function restoreNamedBanners(scope: SystemScope): Promise<number> {
  const rows = await poolFor(scope)
    .update(uploads)
    .set({ releasedAt: null })
    .where(
      and(
        sql`${uploads.purpose}::text = 'offer_banner'`,
        eq(uploads.status, "ready"),
        isNotNull(uploads.releasedAt),
        sql`NOT ${noOfferNames}`,
      ),
    )
    .returning({ id: uploads.id });
  return rows.length;
}

/** issued → expired, or ready → discarded, after the files are gone. */
export async function markSwept(
  scope: SystemScope,
  id: string,
  from: "issued" | "ready",
  reason: string,
): Promise<boolean> {
  const rows = await poolFor(scope)
    .update(uploads)
    .set(
      from === "issued"
        ? { status: "expired", discardedAt: sql`now()` }
        : { status: "discarded", reason, discardedAt: sql`now()` },
    )
    .where(and(eq(uploads.id, id), eq(uploads.status, from)))
    .returning({ id: uploads.id });
  return rows.length === 1;
}
