import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import {
  incomingKeyOf,
  listingPublicPrefixOf,
  type UploadKeyRef,
  variantPrefixOf,
} from "@/lib/uploads";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { processImageInThread } from "@/server/images/thread";
import {
  privateStorage,
  type StorageProvider,
  storage as publicStorage,
  storageConfigured,
} from "@/server/integrations/storage";
import { runImageJobWith } from "@/server/jobs/images-pipeline";
import { issueListingUpload, submitUpload } from "@/server/services/uploads";
import { isJpeg, type PhotoSource } from "./demo-photo-sources";
import { uploads } from "./schema";
import type { Database } from "./client";

/**
 * P4-10 D2 (plan `docs/plans/p4-10-steps.md`): the demo Market's product photos. Committed JPEGs in
 * `seed-assets/listings/` (the seed never needs the network), each with its source, photographer and licence in
 * `sources.json` beside them. A photo goes through the P2-05 pipeline exactly as a seller's does: a presigned PUT to
 * the private `incoming/` key under the seller's own upload row and daily quota, the submit, then the image job (magic
 * bytes, pixel limits, re-encode without metadata) run here at once, so the listing can name it; the public copy on
 * `cdn.` follows the listing's `images:listing-photos` job like any other. Never a direct public write.
 */

/** A refusal the seed skips (the next run tries again); anything else is a bug and stops it. */
export const PHOTO_SKIP_CODES = ["RATE_LIMITED", "UNAVAILABLE", "LIMIT_REACHED"] as const;
export const photoSkipped = (err: unknown): err is AppError =>
  err instanceof AppError && (PHOTO_SKIP_CODES as readonly string[]).includes(err.code);

/** Whether this environment can take photos at all (staging before H-08b had no buckets, KI-235). */
export const photoStorageReady = (): boolean =>
  storageConfigured("private") && storageConfigured("public");

/**
 * One committed photo through the seller's own upload path, processed now. Returns the ready upload's id; a quota or
 * open-upload refusal is thrown as the service's AppError (the caller skips the listing's photos).
 */
async function uploadOne(scope: CustomerScope, dir: string, file: string): Promise<string> {
  const bytes = await readFile(path.join(dir, path.basename(file)));
  if (!isJpeg(bytes)) throw new Error(`demo photo ${file}: not a JPEG`);
  const issued = await issueListingUpload(scope, { contentType: "image/jpeg", size: bytes.length });
  const put = await fetch(issued.url, {
    method: "PUT",
    headers: issued.headers,
    body: new Uint8Array(bytes),
  });
  if (!put.ok) throw new Error(`demo photo ${file}: storage answered ${String(put.status)}`);
  await submitUpload(scope, issued.uploadId);
  const done = await runImageJobWith({ uploadId: issued.uploadId }, scope, processImageInThread);
  if (!("status" in done) || done.status !== "ready")
    throw new Error(`demo photo ${file}: the image job answered ${JSON.stringify(done)}`);
  return issued.uploadId;
}

/** A listing's photos, all or none: the ids in order, ready to be named by a create or an edit. */
export async function uploadListingPhotos(
  scope: CustomerScope,
  dir: string,
  photos: readonly PhotoSource[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const p of photos) ids.push(await uploadOne(scope, dir, p.file));
  return ids;
}

export class ListingFilesRemain extends Error {
  constructor(readonly uploadId: string) {
    super(`files remain under a removed listing photo's prefixes: ${uploadId}`);
    this.name = "ListingFilesRemain";
  }
}

type Buckets = { private: StorageProvider; public: StorageProvider };
const DEFAULT_BUCKETS: Buckets = { private: privateStorage, public: publicStorage };

/**
 * `--reset` (design check LOW 7 carry, C-99 for people): every file of these people's listing photos (the private
 * variants, a raw original left in `incoming/`, the public copy), before their rows go; then each prefix is listed
 * again and anything left throws, so the caller keeps the rows and a re-run finishes it. Returns the objects deleted.
 */
export async function removeListingPhotoFiles(
  database: Database,
  userIds: readonly string[],
  buckets: Buckets = DEFAULT_BUCKETS,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const rows = await database
    .select({ id: uploads.id })
    .from(uploads)
    .where(and(eq(uploads.purpose, "listing"), inArray(uploads.ownerUserId, [...userIds])));
  let deleted = 0;
  for (const { id } of rows) {
    const ref: UploadKeyRef = { id, purpose: "listing", shopId: null };
    deleted += await buckets.private.deletePrefix(variantPrefixOf(ref));
    deleted += await buckets.public.deletePrefix(listingPublicPrefixOf(ref));
    // The raw original lives in the private bucket too (a photo never processed); deleting a missing key is a no-op.
    await buckets.private.delete(incomingKeyOf(ref));
    if (await buckets.private.exists(incomingKeyOf(ref))) throw new ListingFilesRemain(id);
    if ((await buckets.private.list(variantPrefixOf(ref), 1)).length > 0)
      throw new ListingFilesRemain(id);
    if ((await buckets.public.list(listingPublicPrefixOf(ref), 1)).length > 0)
      throw new ListingFilesRemain(id);
  }
  return deleted;
}
