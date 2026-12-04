/**
 * Upload pipeline facts shared by the browser, the web and the worker (P2-05, SECURITY §8, ARCHITECTURE §8).
 * Client-safe: no server imports.
 */

export const UPLOAD_PURPOSES = [
  "logo",
  "cover",
  "gallery",
  "reward",
  "receipt",
  "offer_banner",
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export const UPLOAD_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
] as const;
export type UploadContentType = (typeof UPLOAD_CONTENT_TYPES)[number];

/** ARCHITECTURE §8: images ≤ 8 MB in. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** ARCHITECTURE §8: at most 6 images in a shop's gallery. */
export const GALLERY_MAX = 6;

/**
 * Who may upload what: the shop's photos and the reward image are Settings (owner only, PRODUCT §14); a receipt
 * photo comes from the approve form, which owners and staff both use (PRODUCT §5).
 */
export const STAFF_PURPOSES: readonly UploadPurpose[] = ["receipt"];

/** Receipt photos never become public: the app streams them to the shop's team (COMPLIANCE: 12 months). */
export const PRIVATE_PURPOSES: readonly UploadPurpose[] = ["receipt"];

export const UPLOAD_STATUSES = [
  "issued",
  "submitted",
  "ready",
  "rejected",
  "failed",
  "expired",
  "discarded",
] as const;
export type UploadStatus = (typeof UPLOAD_STATUSES)[number];

/** One processed output. `key` is its storage key (public bucket, or private for receipt photos). */
export type UploadVariant = {
  format: "avif" | "webp";
  width: number;
  height: number;
  key: string;
};

/** The variant an image is shown at: the largest WebP (every browser we support decodes it), else the first. */
export function displayVariant(variants: readonly UploadVariant[]): UploadVariant | null {
  const webp = variants.filter((v) => v.format === "webp").sort((a, b) => b.width - a.width);
  return webp[0] ?? variants[0] ?? null;
}

/** The raw upload's key in the private bucket: derived from the row, never taken from a request. */
export const incomingKeyOf = (u: { shopId: string; id: string }): string =>
  `incoming/${u.shopId}/${u.id}`;

/** Every processed file of one upload lives under this prefix, so a discard removes them all (retries too). */
export const variantPrefixOf = (u: {
  shopId: string;
  id: string;
  purpose: UploadPurpose;
}): string =>
  PRIVATE_PURPOSES.includes(u.purpose)
    ? `receipt-photos/${u.shopId}/${u.id}/`
    : `public/shops/${u.shopId}/${u.id}/`;

/**
 * Pages whose browser code PUTs files straight to storage through a presigned URL (Settings photos, the reward
 * image, the approve form's receipt photo): only these get the storage origin in CSP `connect-src`.
 */
export const UPLOAD_PAGE_PATHS: readonly string[] = ["/dashboard"];
