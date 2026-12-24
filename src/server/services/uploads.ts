import "server-only";
import { z } from "zod";
import { newId } from "@/lib/id";
import type { BannerSpec } from "@/lib/offers/banner-spec";
import { OFFER_MESSAGES } from "@/lib/offers/rules";
import {
  GALLERY_MAX,
  incomingKeyOf,
  displayVariant,
  listingPreviewPath,
  MAX_UPLOAD_BYTES,
  PRIVATE_PURPOSES,
  STAFF_PURPOSES,
  UPLOAD_CONTENT_TYPES,
  UPLOAD_PURPOSES,
  type UploadPurpose,
  type UploadStatus,
} from "@/lib/uploads";
import type { CustomerScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { publicImageUrl } from "@/server/images/cdn";
import { incomingStorage, PRESIGN_EXPIRES_S } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { isInsideTransaction, transaction } from "@/server/repos/_base";
import { readFailedFileRefs } from "@/server/repos/file-jobs";
import { readSellerStanding } from "@/server/repos/listings";
import { canManageOffers } from "@/server/repos/offers";
import {
  countGalleryPlaces,
  countLooseBanners,
  countOpenUploads,
  insertIssuedUpload,
  lockUploadStarts,
  markSubmitted,
  readUpload,
  type UploaderScope,
} from "@/server/repos/uploads";
import { reserveUploadQuota, UploadQuotaUnavailable } from "@/server/security/upload-quota";
import { assertPlanAllows } from "./plan-guard";

/**
 * Uploads from the browser (P2-05, SECURITY §8): issue a presigned PUT, mark it submitted, read its state. The
 * shop's photos and the reward image are the owner's (Settings); staff upload receipt photos (the approve form)
 * and, when the owner lets them manage offers, offer banners (P3-04). RLS and the 0044/0065 guards enforce the
 * same; these checks give the friendly answer first.
 */

export const ISSUE_INPUT = z
  .object({
    shopId: z.uuid().transform((id) => id.toLowerCase()),
    // P4-01: a listing photo is a customer's (`/api/market/uploads`), never a shop's file.
    purpose: z.enum(UPLOAD_PURPOSES).exclude(["listing"]),
    contentType: z.enum(UPLOAD_CONTENT_TYPES),
    size: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
  })
  .strict();
export type IssueInput = z.output<typeof ISSUE_INPUT>;

export const UPLOAD_REF = z
  .object({
    shopId: z.uuid().transform((id) => id.toLowerCase()),
    uploadId: z.uuid().transform((id) => id.toLowerCase()),
  })
  .strict();

/** Uploads one shop may have on their way at once (an hour's worth): a stuck page can't fill the bucket. */
export const OPEN_UPLOADS_MAX = 20;
const OPEN_WINDOW_MS = 60 * 60 * 1000;
/**
 * P3-04 (step C review M1): offer banners no offer uses yet, per shop per 24 h (renders and own uploads). The sweep
 * removes them after 24 h; this keeps a shop from filling storage with renders in between.
 */
export const LOOSE_BANNERS_MAX = 50;
const LOOSE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Per-user limits for the three routes (fail closed: each issue signs a write into our storage). */
export const UPLOAD_LIMITS = {
  issue: { max: 30, windowSec: 600 },
  submit: { max: 60, windowSec: 600 },
  state: { max: 240, windowSec: 60 },
} as const;

/** P4-01 (plan §3): a customer's listing photos: 20 presigned URLs per 10 minutes (fail closed). */
export const LISTING_UPLOAD_LIMITS = {
  ...UPLOAD_LIMITS,
  issue: { max: 20, windowSec: 600 },
} as const;

/** P4-01: a listing photo's issue, `{ contentType, size }` (the purpose and the owner come from the route). */
export const LISTING_ISSUE_INPUT = ISSUE_INPUT.pick({ contentType: true, size: true }).strict();
export type ListingIssueInput = z.output<typeof LISTING_ISSUE_INPUT>;

export const LISTING_UPLOAD_REF = z
  .object({ uploadId: z.uuid().transform((id) => id.toLowerCase()) })
  .strict();

export const OWNER_PHOTOS = "Only the shop's owner can change its photos." as const;
export const TOO_MANY_OPEN =
  "Too many uploads are still in progress. Wait for them to finish, then try again." as const;
export const GALLERY_FULL = `The gallery holds ${String(GALLERY_MAX)} photos. Remove one to add another.`;
export const UPLOAD_NOT_FOUND = "We couldn't find that upload." as const;
export const TOO_MANY_BANNERS =
  "You've made a lot of banners today. Use one you've already made, or try again tomorrow." as const;
export const NOT_RECEIVED = "The photo didn't finish uploading. Please try again." as const;
export const LINK_EXPIRED = "This upload has expired. Please choose the photo again." as const;
/** P4-02: the customer's daily upload quota is used up (the route adds Retry-After to the next UK midnight). */
export const UPLOAD_QUOTA_REACHED =
  "You've added a lot of photos today. You can add more tomorrow." as const;
/** P4-02: the quota can't be checked (Redis down): nothing is issued (fails closed). */
export const UPLOAD_QUOTA_UNAVAILABLE =
  "Photo uploads are briefly unavailable. Please try again in a minute." as const;
/** C-214: the sell form's words for an account that may not sell (admin-blocked or erased) or isn't 18+ confirmed. */
export const LISTING_UPLOAD_ACCOUNT = "Your account can't post on the Market right now." as const;
export const LISTING_UPLOAD_ADULT =
  "Please confirm you're 18 or over to sell on the Market." as const;
/** C-218: a seller suspended from the Marketplace gets no photo URL (the listing services refuse the post too). */
export const LISTING_UPLOAD_SUSPENDED =
  "Your Market account is suspended, so you can't add photos or post listings." as const;
/** Retry-After for a 503 while the quota can't be checked. */
const QUOTA_UNAVAILABLE_RETRY_SEC = 30;

export type IssuedUpload = {
  uploadId: string;
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
};

/**
 * Who may start an upload of `purpose` for the scoped shop, under its plan, with room among its open uploads
 * (shared by the browser's issue and the banner builder's render, P3-04). The caller inserts the row in the same
 * transaction, under the lock taken here, so the limits hold when requests arrive together.
 */
export async function admitUpload(
  scope: ShopScope,
  purpose: UploadPurpose,
  tx: Transaction,
): Promise<void> {
  if (purpose === "offer_banner") {
    // P3-04: the owner, or staff the owner lets manage offers (read live); an offer write under the plan (C-137).
    if (!(await canManageOffers(scope, tx)))
      throw new AppError("FORBIDDEN", OFFER_MESSAGES.noPermission);
    await assertPlanAllows(scope, tx, "offer-create");
  } else {
    if (scope.role !== "owner" && !STAFF_PURPOSES.includes(purpose))
      throw new AppError("FORBIDDEN", OWNER_PHOTOS);
    // P2-10: shop photos are dashboard edits (read-only while restricted); a receipt photo goes with an award.
    if (purpose !== "receipt") await assertPlanAllows(scope, tx, "dashboard-edit");
  }
  // The counts below and the caller's insert are one step per shop: requests that arrive together queue here.
  await lockUploadStarts(scope, tx);
  const since = new Date(Date.now() - OPEN_WINDOW_MS);
  if ((await countOpenUploads(scope, since, tx)) >= OPEN_UPLOADS_MAX)
    throw new AppError("LIMIT_REACHED", TOO_MANY_OPEN);
  if (
    purpose === "offer_banner" &&
    (await countLooseBanners(scope, new Date(Date.now() - LOOSE_WINDOW_MS), tx)) >=
      LOOSE_BANNERS_MAX
  )
    throw new AppError("LIMIT_REACHED", TOO_MANY_BANNERS);
  if (purpose === "gallery" && (await countGalleryPlaces(scope, tx)) >= GALLERY_MAX)
    throw new AppError("LIMIT_REACHED", GALLERY_FULL);
}

export async function issueUpload(
  scope: ShopScope,
  input: IssueInput,
  tx: Transaction,
): Promise<IssuedUpload> {
  await admitUpload(scope, input.purpose, tx);
  const id = newId();
  const { expiresAt } = await insertIssuedUpload(
    scope,
    { id, purpose: input.purpose, contentType: input.contentType, size: input.size },
    PRESIGN_EXPIRES_S,
    tx,
  );
  // Signing is local (no network); the key comes from the row, never from the request.
  const signed = await incomingStorage.presignPut(
    incomingKeyOf({ id, purpose: input.purpose, shopId: scope.shopId }),
    {
      contentType: input.contentType,
      size: input.size,
    },
  );
  return {
    uploadId: id,
    url: signed.url,
    headers: signed.headers,
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * P4-01 (plan §3): a presigned PUT for one of the customer's listing photos, at `incoming/listings/<uploadId>`. At
 * most `OPEN_UPLOADS_MAX` of theirs on their way at once; the route's per-user limit (fail closed) caps the URLs.
 * C-214: an admin-blocked, erased or not-18+-confirmed account gets none; C-218: nor does a seller suspended from
 * the Marketplace. P4-02: within the daily quota (files and bytes per UK day, `UPLOAD_QUOTA`; Redis down → 503,
 * nothing issued).
 * Three steps, so the quota's Redis call never runs inside a database transaction (P4-A close C8, as listings.ts
 * keeps network calls out of transactions): the walls in one transaction, then the quota (counted only
 * when every wall passed), then the row in a second transaction. The open-uploads count takes no lock here
 * (DECISIONS 24 Dec): the quota is atomic and the route's per-user limit caps what requests at once could add.
 * The row is the customer's own (`owner_user_id`, no shop; RLS `uploads_owner_insert`); the image job processes it
 * into the private bucket, and a listing's photos are published only while it is active (`listing-photos.ts`).
 */
export async function issueListingUpload(
  scope: CustomerScope,
  input: ListingIssueInput,
): Promise<IssuedUpload> {
  if (isInsideTransaction())
    throw new Error(
      "issueListingUpload runs outside a transaction (its quota call is a network call)",
    );
  await transaction(scope, async (tx) => {
    // C-214: only an account that may sell gets a URL (the sell form's own walls, before anything is counted).
    const standing = await readSellerStanding(scope, tx);
    if (standing.blocked || standing.erased)
      throw new AppError("FORBIDDEN", LISTING_UPLOAD_ACCOUNT);
    if (!standing.adult) throw new AppError("FORBIDDEN", LISTING_UPLOAD_ADULT);
    if (standing.suspended) throw new AppError("FORBIDDEN", LISTING_UPLOAD_SUSPENDED);
    const since = new Date(Date.now() - OPEN_WINDOW_MS);
    if ((await countOpenUploads(scope, since, tx)) >= OPEN_UPLOADS_MAX)
      throw new AppError("LIMIT_REACHED", TOO_MANY_OPEN);
  });
  await takeUploadQuota(scope.userId, input.size);
  const id = newId();
  const { expiresAt } = await transaction(scope, (tx) =>
    insertIssuedUpload(
      scope,
      { id, purpose: "listing", contentType: input.contentType, size: input.size },
      PRESIGN_EXPIRES_S,
      tx,
    ),
  );
  const signed = await incomingStorage.presignPut(
    incomingKeyOf({ id, purpose: "listing", shopId: null }),
    { contentType: input.contentType, size: input.size },
  );
  return {
    uploadId: id,
    url: signed.url,
    headers: signed.headers,
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * P4-02: one upload of `size` bytes against the customer's daily quota (files and bytes, UK day), counted when the
 * URL is issued (one never used still counts). Last of the checks, so a refusal by any other rule counts nothing.
 */
async function takeUploadQuota(userId: string, size: number): Promise<void> {
  let decision: Awaited<ReturnType<typeof reserveUploadQuota>>;
  try {
    decision = await reserveUploadQuota({ userId, size });
  } catch (err) {
    if (err instanceof UploadQuotaUnavailable)
      throw new AppError("UNAVAILABLE", UPLOAD_QUOTA_UNAVAILABLE, undefined, {
        retryAfterSec: QUOTA_UNAVAILABLE_RETRY_SEC,
      });
    throw err;
  }
  if (decision.kind === "over")
    throw new AppError("RATE_LIMITED", UPLOAD_QUOTA_REACHED, undefined, {
      retryAfterSec: decision.retryAfterSec,
    });
}

export type UploadState = {
  uploadId: string;
  status: UploadStatus;
  /** Why it was refused (`animated`, `too_many_pixels`, …): the page turns it into words. */
  reason: string | null;
  /** A public image's largest WebP once ready (none for a private receipt or listing photo). */
  previewUrl: string | null;
};

/**
 * The browser finished its PUT: the object must be there with the declared size, and its ETag is pinned, so the
 * job reads exactly this object. The submit and the job's outbox row are one transaction. A repeat of a finished
 * submit answers with the current state (the browser may retry on a lost response).
 */
export async function submitUpload(scope: UploaderScope, uploadId: string): Promise<UploadState> {
  const row = await readUpload(scope, uploadId);
  // A rendered banner (P3-04) has no browser PUT: the worker submits it, never this route (step C review L4).
  // Only the person who started the upload submits it: the job runs as them, and refuses anyone else's submit.
  if (!row || row.renderSpec !== null || row.requestedBy !== scope.userId)
    throw new AppError("NOT_FOUND", UPLOAD_NOT_FOUND);
  if (row.status !== "issued") return stateOf(row);
  const head = await incomingStorage.head(incomingKeyOf(row));
  if (!head?.etag || head.size !== row.size) throw new AppError("VALIDATION", NOT_RECEIVED);
  const done = await transaction(scope, async (tx) => {
    if (!(await markSubmitted(scope, row.id, head.etag, tx))) return false;
    await writeOutbox(scope, tx, "images", "process", { uploadId: row.id });
    return true;
  });
  if (!done) {
    const now = await readUpload(scope, uploadId);
    if (now && now.status !== "issued") return stateOf(now);
    throw new AppError("VALIDATION", LINK_EXPIRED);
  }
  return { uploadId: row.id, status: "submitted", reason: null, previewUrl: null };
}

export async function readUploadState(
  scope: UploaderScope,
  uploadId: string,
): Promise<UploadState> {
  const row = await readUpload(scope, uploadId);
  if (!row) throw new AppError("NOT_FOUND", UPLOAD_NOT_FOUND);
  const state = stateOf(row);
  // fix-qa-1212 Owner 3: a rendered banner whose job failed for good stays `issued` on its row (the worker never
  // reached it); the builder must stop waiting, so it reads as failed. The ref is the id of the row just read.
  if (
    scope.kind === "shop" &&
    row.purpose === "offer_banner" &&
    (row.status === "issued" || row.status === "submitted") &&
    (await bannerJobFailed(scope, row.id))
  ) {
    return { ...state, status: "failed" };
  }
  return state;
}

/** Security review L5: a failed read of the job's state leaves the banner "still rendering", never an error. */
async function bannerJobFailed(scope: ShopScope, uploadId: string): Promise<boolean> {
  try {
    return (await readFailedFileRefs(scope, "images/offer-banner", [uploadId])).has(uploadId);
  } catch (err) {
    log().warn({ err, uploadId }, "banner job state unavailable");
    return false;
  }
}

function stateOf(row: NonNullable<Awaited<ReturnType<typeof readUpload>>>): UploadState {
  let previewUrl: string | null = null;
  if (row.status === "ready" && row.variants && row.purpose === "listing") {
    // P4-01 step G2: private until its listing is live; the owner sees it through the streamed preview route.
    if (!row.releasedAt) previewUrl = listingPreviewPath(row.id);
  } else if (row.status === "ready" && row.variants && !PRIVATE_PURPOSES.includes(row.purpose)) {
    const best = displayVariant(row.variants);
    if (best) previewUrl = publicImageUrl(best.key);
  }
  return { uploadId: row.id, status: row.status, reason: row.reason, previewUrl };
}

/**
 * P3-04 step C: the banner builder's "use this banner". Same gate as an upload of an offer banner (`admitUpload`),
 * then an `issued` PNG upload row and its `images:offer-banner` job in the caller's transaction; the worker
 * renders, processes and publishes it, and the builder polls its state like any upload. The spec lives on the
 * row (`render_spec`, migration 0066), the job carries the id only. The declared size is a placeholder until the
 * render replaces it with the PNG's.
 */
export async function renderBannerUpload(
  scope: ShopScope,
  spec: BannerSpec,
  tx: Transaction,
): Promise<{ uploadId: string }> {
  await admitUpload(scope, "offer_banner", tx);
  const id = newId();
  await insertIssuedUpload(
    scope,
    { id, purpose: "offer_banner", contentType: "image/png", size: 1, renderSpec: spec },
    PRESIGN_EXPIRES_S,
    tx,
  );
  await writeOutbox(scope, tx, "images", "offer-banner", { uploadId: id });
  return { uploadId: id };
}
