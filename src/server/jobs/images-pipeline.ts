import "server-only";
import { createHash } from "node:crypto";
import { newId } from "@/lib/id";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import {
  displayVariant,
  incomingKeyOf,
  listingPublicPrefixOf,
  MAX_UPLOAD_BYTES,
  PRIVATE_PURPOSES,
  publishedListingKey,
  uploadShopId,
  type UploadVariant,
  variantPrefixOf,
} from "@/lib/uploads";
import { systemScope, type SystemScope, type TenantScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { publicImageUrl } from "@/server/images/cdn";
import type { ImagePurpose, UploadContentType } from "@/server/images/process";
import { ImageRejected } from "@/server/images/rejected";
import type { ThreadVariant } from "@/server/images/thread-entry";
import { variantKeys } from "@/server/images/variant-keys";
import {
  incomingStorage,
  ObjectChanged,
  ObjectTooLarge,
  privateStorage,
  storage,
  type StorageProvider,
} from "@/server/integrations/storage";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readJobWatermark, saveJobWatermark } from "@/server/repos/jobs";
import { shopFilesRefused } from "@/server/repos/shop-archive";
import {
  abandonedUploads,
  discardableUploads,
  freeGalleryPlace,
  insertGalleryRow,
  listingPhotoStates,
  listingPhotosToResync,
  lockShopPhoto,
  lockUploadForJob,
  markFinishedWithout,
  markReady,
  markReleased,
  markRenderSubmitted,
  markSwept,
  readUploadForJob,
  releaseOrphanListingPhotos,
  releaseUnusedBanners,
  restoreNamedBanners,
  setShopPhoto,
  stalledUploads,
  type SweepRow,
  type UploadRecord,
  uploadOwnerClosed,
} from "@/server/repos/uploads";
import { invalidateShopLanding } from "@/server/services/shop-landing";

/**
 * `images:process` (P2-05, SECURITY §8, ARCHITECTURE §8): one submitted upload. The payload is the upload id only;
 * the shop, purpose, declared type and pinned ETag come from the row. Runs under the submitting team member's (or,
 * for a listing photo, P4-01, the customer's) scope, which must match the row. Order: read exactly the submitted object (If-Match, capped at 8 MB) → the image
 * thread (magic bytes, pixel/frame limits, decode, re-encode, no metadata) → write the variants under the upload's
 * own prefix → one transaction publishes them (logo/cover/gallery go live; the old photo is released) → the raw
 * object is deleted. A failure before the publish leaves the old image live; the retry writes again.
 */

const JOB_SCOPE = systemScope("worker: image upload (one shop, from the upload row)");

export type ImageJobResult =
  | { uploadId: string; status: "ready"; live: boolean; variants: number }
  | { uploadId: string; status: "rejected"; reason: string }
  | {
      uploadId: string;
      skipped:
        | "not-found"
        | "not-submitted"
        | "scope-mismatch"
        | "shop-closed"
        | "owner-closed"
        | "lost-race";
    };

const bucketFor = (row: Pick<UploadRecord, "purpose">): StorageProvider =>
  PRIVATE_PURPOSES.includes(row.purpose) ? privateStorage : storage;

/**
 * C-127: the raw original goes before the row is finished. A finished row is never swept again, so marking first
 * and failing the delete would leave the unchecked original in storage for good; a failed delete here leaves the
 * row `submitted`, for the job's retry or the stalled sweep (which deletes the original too).
 */
async function reject(row: UploadRecord, reason: string): Promise<ImageJobResult> {
  await incomingStorage.delete(incomingKeyOf(row));
  await markFinishedWithout(JOB_SCOPE, row.id, "rejected", reason);
  log().info({ uploadId: row.id, shopId: row.shopId, reason }, "image upload rejected");
  return { uploadId: row.id, status: "rejected", reason };
}

async function readIncoming(row: UploadRecord): Promise<Buffer | string> {
  try {
    return await incomingStorage.getCapped(
      incomingKeyOf(row),
      MAX_UPLOAD_BYTES,
      row.etag ?? undefined,
    );
  } catch (err) {
    if (err instanceof ObjectTooLarge) return "too_large";
    if (err instanceof ObjectChanged) return "changed";
    if ((err as { name?: string }).name === "NoSuchKey") return "missing";
    throw err;
  }
}

/** The URL a shop photo is shown at (`displayVariant`). */
function liveUrl(variants: UploadVariant[]): string {
  const best = displayVariant(variants);
  if (!best) throw new Error("an image with no variants can't go live");
  return publicImageUrl(best.key);
}

export type Published = { live: boolean; shopCode?: string } | { full: true } | { lost: true };

/** Makes the processed image the row's result, and (logo, cover, gallery) the shop's, in one transaction. */
function publish(row: UploadRecord, variants: UploadVariant[]): Promise<Published> {
  return transaction(JOB_SCOPE, (tx) => publishIn(tx, row, variants));
}

/** The publish step inside a caller's transaction (the job's system scope; the E2E hook's test-owner one). */
export async function publishIn(
  tx: Transaction,
  row: UploadRecord,
  variants: UploadVariant[],
): Promise<Published> {
  const locked = await lockUploadForJob(tx, row.id);
  if (!locked || locked.status !== "submitted") return { lost: true };
  if (row.purpose === "logo" || row.purpose === "cover") {
    const shopId = uploadShopId(row);
    const current = await lockShopPhoto(tx, shopId, row.purpose);
    // An older upload finishing after a newer one never replaces it (the owner's latest choice wins).
    const newer =
      !current ||
      current.uploadId === null ||
      current.submittedAt === null ||
      (locked.submittedAt !== null && current.submittedAt <= locked.submittedAt);
    await markReady(tx, row.id, variants, newer);
    if (!newer) {
      await markReleased(tx, row.id);
      return { live: false };
    }
    const shopCode = await setShopPhoto(tx, shopId, row.purpose, row.id, liveUrl(variants));
    if (current?.uploadId) await markReleased(tx, current.uploadId);
    return shopCode === null ? { live: true } : { live: true, shopCode };
  }
  if (row.purpose === "gallery") {
    const shopId = uploadShopId(row);
    const place = await freeGalleryPlace(tx, shopId);
    if (place === null) return { full: true };
    await markReady(tx, row.id, variants, true);
    await insertGalleryRow(tx, {
      id: newId(),
      shopId,
      uploadId: row.id,
      position: place,
    });
    return { live: true };
  }
  // Reward images go live through the rewards change (14 days' notice); receipt photos stay private.
  await markReady(tx, row.id, variants, false);
  return { live: false };
}

/** Writes the processed variants under the upload's own prefix, in its bucket (public, or private for receipts). */
export async function writeVariants(
  row: UploadRecord,
  processed: readonly ThreadVariant[],
): Promise<UploadVariant[]> {
  const bucket = bucketFor(row);
  const prefix = variantPrefixOf(row);
  const keys = variantKeys(prefix, processed);
  const variants: UploadVariant[] = [];
  for (const [i, v] of processed.entries()) {
    // P5-08 E2: each file's name lists its siblings, so the shop's one stored URL yields the srcset.
    const key = keys[i];
    if (key === undefined) throw new Error("a processed variant without a key");
    await bucket.put(key, Buffer.from(v.body), `image/${v.format}`);
    variants.push({ format: v.format, width: v.width, height: v.height, key });
  }
  return variants;
}

/**
 * The image processor: the isolated image thread (`images-job.ts`, the worker); the E2E test hook runs the same
 * pipeline in-process. This module never imports the thread, so the web bundle can reach it (the thread's entry
 * URL would pull the repo into Turbopack's trace).
 */
export type ImageProcessor = (
  bytes: Buffer,
  declared: UploadContentType,
  purpose: ImagePurpose,
) => Promise<ThreadVariant[]>;

export async function runImageJobWith(
  { uploadId }: { uploadId: string },
  scope: TenantScope,
  process: ImageProcessor,
): Promise<ImageJobResult> {
  const row = await readUploadForJob(JOB_SCOPE, uploadId);
  if (!row) return { uploadId, skipped: "not-found" };
  if (row.status !== "submitted") return { uploadId, skipped: "not-submitted" };
  const refused = await refusedBeforeReading(row, scope);
  if (refused) {
    await incomingStorage.delete(incomingKeyOf(row)); // C-127: original first, as in reject()
    await markFinishedWithout(JOB_SCOPE, row.id, "failed", REFUSED_REASON[refused]);
    return { uploadId, skipped: refused };
  }

  const bytes = await readIncoming(row);
  if (typeof bytes === "string") return reject(row, bytes);
  let processed;
  try {
    processed = await process(bytes, row.contentType, row.purpose);
  } catch (err) {
    if (err instanceof ImageRejected) return reject(row, err.reason);
    throw err; // timeout or crash: the job is retried; the old image stays live
  }

  return finishProcessed(row, processed, true);
}

const REFUSED_REASON = {
  "scope-mismatch": "scope_mismatch",
  "shop-closed": "shop_closed",
  "owner-closed": "owner_closed",
} as const;

/**
 * Why an upload is refused before its bytes are read, or null. The job runs under the submitting request's scope,
 * which must match the row (never reachable through the app: the request wrote both): a shop's file under that
 * shop's member, a customer's listing photo (P4-01) under that customer. A closed shop (P2-12, C-99), or an erased or
 * blocked customer (P4-01 plan §9 MUST 8), takes no new file.
 */
async function refusedBeforeReading(
  row: UploadRecord,
  scope: TenantScope,
): Promise<"scope-mismatch" | "shop-closed" | "owner-closed" | null> {
  const owner = row.ownerUserId;
  const matches =
    row.purpose === "listing"
      ? scope.kind === "customer" && owner !== null && scope.userId === owner
      : scope.kind === "shop" && scope.shopId === row.shopId;
  if (!matches || scope.userId !== row.requestedBy) {
    log().error(
      { uploadId: row.id, scope: scope.kind },
      "image job: scope does not match the upload row",
    );
    return "scope-mismatch";
  }
  if (owner !== null) return (await uploadOwnerClosed(JOB_SCOPE, owner)) ? "owner-closed" : null;
  if (scope.kind !== "shop") return "scope-mismatch"; // narrowed above; kept for the type
  const closed = await transaction(JOB_SCOPE, (tx) =>
    shopFilesRefused(JOB_SCOPE, tx, { shopId: scope.shopId, kind: "closed" }),
  );
  return closed ? "shop-closed" : null;
}

/**
 * The shared end of an image job: write the variants, publish them in one transaction, then (for a browser
 * upload) delete the raw original. A lost race removes this attempt's files; a full gallery rejects.
 */
async function finishProcessed(
  row: UploadRecord,
  processed: readonly ThreadVariant[],
  hasIncoming: boolean,
): Promise<ImageJobResult> {
  const uploadId = row.id;
  const bucket = bucketFor(row);
  const prefix = variantPrefixOf(row);
  const variants = await writeVariants(row, processed);

  const outcome = await publish(row, variants);
  if ("lost" in outcome) {
    // The sweep failed it, or a retry finished first: this attempt's files go, the row keeps its state.
    const latest = await readUploadForJob(JOB_SCOPE, row.id);
    if (latest?.status !== "ready") await bucket.deletePrefix(prefix);
    return { uploadId, skipped: "lost-race" };
  }
  if ("full" in outcome) {
    await bucket.deletePrefix(prefix);
    return reject(row, "gallery_full");
  }
  // The landing page shows the shop's logo and cover: drop its cached copy now the new one is committed.
  if ("shopCode" in outcome && outcome.shopCode) await invalidateShopLanding(outcome.shopCode);
  if (hasIncoming) await incomingStorage.delete(incomingKeyOf(row));
  log().info(
    { uploadId, shopId: row.shopId, purpose: row.purpose, live: outcome.live },
    "image upload ready",
  );
  return { uploadId, status: "ready", live: outcome.live, variants: variants.length };
}

// ── Listing photos: the public copy (P4-01 plan §9 MUST 6) ─────────────────────────────────────────────────────

export type ListingPhotoSync = { published: number; withdrawn: number };

/** Copies one photo's private variants to its public prefix (same file names; the CDN serves them). */
async function publishListingPhoto(id: string, variants: readonly UploadVariant[]): Promise<void> {
  for (const v of variants) {
    const file = await privateStorage.get(v.key);
    if (!file) throw new Error(`listing photo ${id}: a private variant is missing`); // retried
    await storage.put(publishedListingKey(id, v.key), file.body, `image/${v.format}`);
  }
}

/**
 * `images:listing-photos` (P4-01 plan §9 MUST 6): brings these listing photos' public copies in line with their
 * listings. A photo has a public copy exactly while a listing that is `active`, unexpired and whose seller is neither
 * blocked nor erased names it (`listingPhotoStates`); anything else has its copy removed. State-based, so a retry or
 * an out-of-order run converges: after copying, the state is read again, and a photo withdrawn meanwhile has its
 * copy removed (a withdrawal's own job, written after the change, removes it in any order). The listing service
 * writes this job beside every change of a listing's photos or status; the sweep's discard removes any copy left.
 */
export async function syncListingPhotos(
  scope: SystemScope,
  { uploadIds }: { uploadIds: readonly string[] },
): Promise<ListingPhotoSync> {
  let published = 0;
  let withdrawn = 0;
  const states = await listingPhotoStates(scope, uploadIds);
  for (const st of states) {
    if (st.published && st.variants?.length) {
      await publishListingPhoto(st.id, st.variants);
      published += 1;
    }
  }
  const after = new Map(
    (await listingPhotoStates(scope, uploadIds)).map((st) => [st.id, st.published]),
  );
  for (const id of uploadIds) {
    if (after.get(id) === true) continue;
    await storage.deletePrefix(listingPublicPrefixOf({ id }));
    withdrawn += 1;
  }
  return { published, withdrawn };
}

/** Every file of one upload: its variants, and (a listing photo) its public copy. Idempotent. */
async function deleteUploadFiles(r: SweepRow): Promise<void> {
  await bucketFor(r).deletePrefix(variantPrefixOf(r));
  if (r.purpose === "listing") await storage.deletePrefix(listingPublicPrefixOf(r));
}

// ── Banner renders (P3-04) ──────────────────────────────────────────────────────────────────────────────────

/** Renders a banner spec to its 1600 × 900 PNG (the worker: `banner-render.ts`, a child process). */
export type BannerRenderer = (spec: BannerSpec) => Promise<Buffer>;

/**
 * `images:offer-banner` (P3-04 step C, plan §4): the builder's banner, rendered and put through the same pipeline
 * as an upload. `renderBannerAction` wrote the `issued` row (purpose `offer_banner`, PNG, its spec in
 * `render_spec`) and this job (the id only) in one
 * transaction, under the requesting team member's scope, which must match the row. Order: render (its own
 * process) → `processImage` on the PNG (the image thread: decode, re-encode, 640/1280 AVIF + WebP) → the row
 * becomes `submitted` with the PNG's size and hash → variants written and published (`ready`, unattached until
 * an offer save attaches it; the sweep removes it after 24 h otherwise). A retry finds the row `submitted` and
 * renders again (deterministic: same keys). Never touches the incoming bucket.
 */
export async function runBannerJobWith(
  { uploadId }: { uploadId: string },
  scope: TenantScope,
  render: BannerRenderer,
  process: ImageProcessor,
): Promise<ImageJobResult> {
  const row = await readUploadForJob(JOB_SCOPE, uploadId);
  if (!row) return { uploadId, skipped: "not-found" };
  if (row.purpose !== "offer_banner" || (row.status !== "issued" && row.status !== "submitted"))
    return { uploadId, skipped: "not-submitted" };
  const open = ["issued", "submitted"] as const;
  if (scope.kind !== "shop" || scope.shopId !== row.shopId || scope.userId !== row.requestedBy) {
    log().error({ uploadId, scope: scope.kind }, "banner job: scope does not match the upload row");
    await markFinishedWithout(JOB_SCOPE, row.id, "failed", "scope_mismatch", undefined, open);
    return { uploadId, skipped: "scope-mismatch" };
  }
  if (
    await transaction(JOB_SCOPE, (tx) =>
      shopFilesRefused(JOB_SCOPE, tx, { shopId: scope.shopId, kind: "closed" }),
    )
  ) {
    await markFinishedWithout(JOB_SCOPE, row.id, "failed", "shop_closed", undefined, open);
    return { uploadId, skipped: "shop-closed" };
  }

  // The spec was validated when the row was written; checked again here (a stale or edited row fails, not renders).
  const parsed = BANNER_SPEC.safeParse(row.renderSpec);
  if (!parsed.success) {
    await markFinishedWithout(JOB_SCOPE, row.id, "failed", "bad_spec", undefined, open);
    return { uploadId, skipped: "not-submitted" };
  }
  const png = await render(parsed.data); // a failure (timeout, crash) is retried
  let processed: ThreadVariant[];
  try {
    processed = await process(png, "image/png", "offer_banner");
  } catch (err) {
    if (err instanceof ImageRejected) {
      await markFinishedWithout(JOB_SCOPE, row.id, "rejected", err.reason, undefined, open);
      log().error({ uploadId, reason: err.reason }, "banner render refused by the pipeline");
      return { uploadId, status: "rejected", reason: err.reason };
    }
    throw err;
  }
  if (row.status === "issued") {
    const etag = `render-${createHash("sha256").update(png).digest("hex").slice(0, 32)}`;
    if (!(await markRenderSubmitted(JOB_SCOPE, row.id, { size: png.length, etag }))) {
      return { uploadId, skipped: "lost-race" }; // expired by the sweep, or another attempt moved it
    }
  }
  const submitted = await readUploadForJob(JOB_SCOPE, row.id);
  if (submitted?.status !== "submitted") return { uploadId, skipped: "lost-race" };
  return finishProcessed(submitted, processed, false);
}

// ── Sweep ───────────────────────────────────────────────────────────────────────────────────────────────────

/** An issued upload may still be submitted this long after its URL died (the 0044 guard allows the same). */
export const SUBMIT_GRACE_MS = 60 * 60 * 1000;
/** A submitted upload the job hasn't finished after this is failed (retries take minutes). */
export const STALLED_MS = 60 * 60 * 1000;
/** A released photo's files stay this long, so a page rendered just before the change still shows it. */
export const RELEASED_KEEP_MS = 24 * 60 * 60 * 1000;
/** A ready image nothing uses (reward never saved, receipt never approved) goes after this. */
export const UNUSED_KEEP_MS = 24 * 60 * 60 * 1000;
/** P4-01: a listing photo attached this long ago that no listing names any more is released by the sweep. */
export const ORPHAN_LISTING_PHOTO_MS = 24 * 60 * 60 * 1000;
/**
 * P4-01 (review M2) + P4-10 (FOLLOWUPS L302): the sweep re-syncs photos of listings that ran out, or whose seller was
 * blocked or unblocked, since its last completed run (a watermark in `job_cursors`), so a worker outage of any length
 * is covered and each change is re-synced about once. With no watermark yet (a fresh deploy, or one in the future
 * after a clock jump) it looks back this far.
 */
export const LISTING_RESYNC_FIRST_WINDOW_MS = 48 * 60 * 60 * 1000;
/** The watermark is saved this far behind the sweep's clock: worker/DB clock skew and a block stamped mid-sweep. */
export const LISTING_RESYNC_OVERLAP_MS = 10 * 60 * 1000;
export const LISTING_RESYNC_CURSOR = "uploads:listing-resync";
/** COMPLIANCE retention: receipt photos are kept 12 months. */
export const RECEIPT_PHOTO_MONTHS = 12;
const SWEEP_BATCH = 100;

function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/**
 * A stalled upload is failed under its row lock, the same lock a job's publish takes, so a late job either
 * published first (the row is no longer `submitted` and its files stay) or finds the row failed and removes its
 * own files ("lost"). Without the lock the sweep could delete a prefix a job then published (P2-A close review
 * M3). Files still go before the mark is committed (C-127): a failed delete rolls the mark back for the next hour.
 */
async function failStalled(scope: SystemScope, r: SweepRow): Promise<boolean> {
  return transaction(scope, async (tx) => {
    const locked = await lockUploadForJob(tx, r.id);
    if (locked?.status !== "submitted") return false;
    const marked = await markFinishedWithout(scope, r.id, "failed", "stalled", tx);
    await incomingStorage.delete(incomingKeyOf(r));
    await bucketFor(r).deletePrefix(variantPrefixOf(r));
    return marked;
  });
}

/**
 * P2-13 erasure: deletes these ready images' files now and marks them discarded with `reason` (files first, then
 * the row, like the sweep: a crash repeats the idempotent delete). Returns how many rows were marked.
 */
export async function discardUploadsNow(
  scope: SystemScope,
  rows: readonly SweepRow[],
  reason: string,
): Promise<number> {
  let discarded = 0;
  for (const r of rows) {
    await deleteUploadFiles(r);
    if (await markSwept(scope, r.id, "ready", reason)) discarded += 1;
  }
  return discarded;
}

/**
 * `scheduled:uploads-sweep` (hourly). The abandoned and discard steps delete files first, then mark the row, so a
 * crash between the two repeats the (idempotent) delete next hour rather than leaving a file no row points at. The
 * stalled step (`failStalled`) marks first and deletes inside the same transaction, under the row lock, so a rollback
 * keeps the row `submitted` and the next sweep retries it.
 */
export async function sweepUploads(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{
  expired: number;
  stalled: number;
  discarded: number;
  restored: number;
  orphaned: number;
  withdrawn: number;
}> {
  let expired = 0;
  let stalled = 0;
  let discarded = 0;

  for (;;) {
    const due = await abandonedUploads(
      scope,
      new Date(now.getTime() - SUBMIT_GRACE_MS),
      SWEEP_BATCH,
    );
    for (const r of due) {
      await incomingStorage.delete(incomingKeyOf(r));
      if (await markSwept(scope, r.id, "issued", "abandoned")) expired += 1;
    }
    if (due.length < SWEEP_BATCH) break;
  }

  for (;;) {
    const due = await stalledUploads(scope, new Date(now.getTime() - STALLED_MS), SWEEP_BATCH);
    for (const r of due) if (await failStalled(scope, r)) stalled += 1;
    if (due.length < SWEEP_BATCH) break;
  }

  await releaseUnusedBanners(scope, new Date(now.getTime() - UNUSED_KEEP_MS), now);
  const restored = await restoreNamedBanners(scope);
  // P4-01 (plan §9 MUST 1) safety net: a listing photo no listing names for a day is released (files a day later).
  const orphaned = await releaseOrphanListingPhotos(
    scope,
    new Date(now.getTime() - ORPHAN_LISTING_PHOTO_MS),
    now,
  );
  // P4-01 (review M2, plan §9 MUST 6): a listing that ran out, or whose seller an admin blocked, writes no job;
  // its public copies are withdrawn here, within the hour (and a P4-04 unblock's come back the same way).
  let withdrawn = 0;
  const mark = await readJobWatermark(scope, LISTING_RESYNC_CURSOR);
  const since =
    mark && mark.getTime() <= now.getTime()
      ? mark
      : new Date(now.getTime() - LISTING_RESYNC_FIRST_WINDOW_MS);
  const resync = await listingPhotosToResync(scope, since, now);
  for (let i = 0; i < resync.length; i += SWEEP_BATCH)
    withdrawn += (await syncListingPhotos(scope, { uploadIds: resync.slice(i, i + SWEEP_BATCH) }))
      .withdrawn;
  // Only a resync that went through moves the watermark: a failed one is tried again from the same point next hour.
  await saveJobWatermark(
    scope,
    LISTING_RESYNC_CURSOR,
    new Date(now.getTime() - LISTING_RESYNC_OVERLAP_MS),
  );
  for (;;) {
    const due = await discardableUploads(
      scope,
      {
        releasedBefore: new Date(now.getTime() - RELEASED_KEEP_MS),
        unusedBefore: new Date(now.getTime() - UNUSED_KEEP_MS),
        retentionBefore: monthsBefore(now, RECEIPT_PHOTO_MONTHS),
      },
      SWEEP_BATCH,
    );
    for (const r of due) {
      await deleteUploadFiles(r);
      if (await markSwept(scope, r.id, "ready", r.why)) discarded += 1;
    }
    if (due.length < SWEEP_BATCH) break;
  }
  return { expired, stalled, discarded, restored, orphaned, withdrawn };
}
