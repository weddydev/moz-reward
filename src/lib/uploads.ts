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
  "listing",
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

/**
 * Variants written to the private bucket: receipt photos never become public (the app streams them to the shop's
 * team, COMPLIANCE: 12 months); a listing photo is copied to the public bucket only once its listing is active
 * (P4-01 plan §9 MUST 6: no unmoderated public images).
 */
export const PRIVATE_PURPOSES: readonly UploadPurpose[] = ["receipt", "listing"];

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

/**
 * P5-08 E2: a processed image's files name their siblings, so the one URL a read model already carries (a shop's
 * `logo_url`/`cover_url`, a reward picture) yields the whole set as a `srcset`, with no extra read and no new column.
 * File name: `<set>-<formats>_<w1>_<w2>…-<width>.<format>`: `set` is the hex content hash of the whole set (each
 * file stays immutable under its key), `formats` is `aw`, `a` or `w` (AVIF and/or WebP), then every width written
 * (ascending, each in every listed format), then this file's own width and format. A name in the older
 * `<hash>-<width>.<format>` form has no siblings to name: it is shown as it is (`photoSrcSets` → null).
 */
export type VariantSet = {
  /** 16 hex characters. */
  set: string;
  formats: readonly ("avif" | "webp")[];
  widths: readonly number[];
};

const SET_FILE = /^([0-9a-f]{16})-(aw|a|w)((?:_[1-9]\d{0,3}){1,4})-([1-9]\d{0,3})\.(avif|webp)$/;

/** The file name of one member of a set (`variantSetOf` gives the set). */
export function variantFileName(set: VariantSet, width: number, format: "avif" | "webp"): string {
  const formats = `${set.formats.includes("avif") ? "a" : ""}${set.formats.includes("webp") ? "w" : ""}`;
  const widths = [...new Set(set.widths)].sort((a, b) => a - b).map(String);
  const name = `${set.set}-${formats}_${widths.join("_")}-${String(width)}.${format}`;
  if (!SET_FILE.test(name) || !set.widths.includes(width) || !set.formats.includes(format))
    throw new Error(`not a variant of its own set: ${name}`);
  return name;
}

/** `srcset` strings (width descriptors, narrowest first) per format; null for a format the set doesn't have. */
export type PhotoSrcSets = { avif: string | null; webp: string | null };

/**
 * The srcsets of a stored photo URL whose file name names its set (above); null for anything else (an older
 * upload, a demo photo, a query or fragment). Only the URL's last path segment changes, to names the set itself
 * lists: no caller can ask for a size the pipeline didn't write, and no other path is ever produced.
 */
export function photoSrcSets(url: string): PhotoSrcSets | null {
  if (url.includes("?") || url.includes("#")) return null;
  const slash = url.lastIndexOf("/");
  if (slash < 0) return null;
  const m = SET_FILE.exec(url.slice(slash + 1));
  if (!m) return null;
  const [, set = "", fmt = "", list = "", own = "", ext = ""] = m;
  const widths = list.slice(1).split("_").map(Number);
  const sorted = widths.every((w, i) => i === 0 || w > (widths[i - 1] ?? 0));
  if (!sorted || !widths.includes(Number(own)) || !fmt.includes(ext[0] ?? "")) return null;
  const base = url.slice(0, slash + 1);
  const srcset = (format: "avif" | "webp"): string =>
    widths
      .map((w) => `${base}${set}-${fmt}${list}-${String(w)}.${format} ${String(w)}w`)
      .join(", ");
  return {
    avif: fmt.includes("a") ? srcset("avif") : null,
    webp: fmt.includes("w") ? srcset("webp") : null,
  };
}

/**
 * What a storage key is derived from (P4-01 plan §9 MUST 2): a shop's upload lives under its shop; a customer's
 * `listing` photo (no shop) under its upload id only, so no user id ever appears in a path.
 */
export type UploadKeyRef = { id: string; purpose: UploadPurpose; shopId: string | null };

/** A shop purpose's shop (the DB CHECK `uploads_owner_shape` makes null impossible there; checked, never `!`). */
export function uploadShopId(u: UploadKeyRef): string {
  if (u.shopId === null) throw new Error(`upload ${u.id}: purpose ${u.purpose} needs a shop`);
  return u.shopId;
}

/** The raw upload's key in the private bucket: derived from the row, never taken from a request. */
export const incomingKeyOf = (u: UploadKeyRef): string =>
  u.purpose === "listing" ? `incoming/listings/${u.id}` : `incoming/${uploadShopId(u)}/${u.id}`;

/** Every processed file of one upload lives under this prefix, so a discard removes them all (retries too). */
export function variantPrefixOf(u: UploadKeyRef): string {
  if (u.purpose === "listing") return `listing-photos/${u.id}/`;
  return u.purpose === "receipt"
    ? `receipt-photos/${uploadShopId(u)}/${u.id}/`
    : `public/shops/${uploadShopId(u)}/${u.id}/`;
}

/** Where an active listing's photo is published (public bucket); removed when the listing ends (§9 MUST 6). */
export const listingPublicPrefixOf = (u: { id: string }): string => `public/listings/${u.id}/`;

/** One file name: no directories, no dot segments (a variant key ends `<hash>-<width>.<format>`). */
const VARIANT_FILE = /^[\w-]+\.(?:avif|webp)$/;

/** Whether a storage key is one processed file of this very upload: its own prefix, then a plain file name. */
export function isVariantKeyOf(u: UploadKeyRef, key: string): boolean {
  const prefix = variantPrefixOf(u);
  return key.startsWith(prefix) && VARIANT_FILE.test(key.slice(prefix.length));
}

/**
 * The public copy of one of a listing photo's private variants (P4-01 plan §9 MUST 6): the same file name under
 * `public/listings/<uploadId>/`. A key outside the upload's own private prefix is refused, so a corrupt row can never
 * publish another file.
 */
export function publishedListingKey(uploadId: string, privateKey: string): string {
  const listing: UploadKeyRef = { id: uploadId, purpose: "listing", shopId: null };
  if (!isVariantKeyOf(listing, privateKey))
    throw new Error(`listing photo ${uploadId}: variant key outside its own prefix`);
  return `${listingPublicPrefixOf(listing)}${privateKey.slice(variantPrefixOf(listing).length)}`;
}

/** P4-01: the sell form, `/market/sell` (create) and `/market/sell/<listingId>` (edit), uploads listing photos. */
export const LISTING_SELL_PATH = "/market/sell";

/**
 * P4-01 step G2: the owner's own view of one of their listing photos (the sell form, My listings, their listing while
 * it waits for review): same-origin, streamed from the private bucket after the owner check, never cached.
 */
export const listingPreviewPath = (uploadId: string): string =>
  `/api/market/uploads/preview?uploadId=${encodeURIComponent(uploadId)}`;

/**
 * Pages whose browser code PUTs files straight to storage through a presigned URL (Settings photos, the reward
 * image, the approve form's receipt photo, a listing's photos): only these get the storage origin in CSP
 * `connect-src` (P4-01 design check LOW: the create and edit routes only, never the rest of the Market).
 */
export const UPLOAD_PAGE_PATHS: readonly string[] = ["/dashboard", LISTING_SELL_PATH];
