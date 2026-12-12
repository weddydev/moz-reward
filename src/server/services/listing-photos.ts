import "server-only";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { writeOutbox } from "@/server/jobs/outbox";

/**
 * P4-01 (plan §9 MUST 6): a listing photo is public only while its listing is active. Every change that can move a
 * photo in or out of that state (create, edit, renew, sold, end, delete; P4-04's approve and remove) writes this job
 * in its own transaction, naming the photos before and after the change; the worker (`syncListingPhotos`) copies
 * or removes each public copy to match. Ids only. P4-04: a seller's suspension and its lifting name all their open
 * listings' photos (a suspended seller's copies go: `listingPhotoStates`).
 */
const SYNC_BATCH = 10;

export async function queueListingPhotoSync(
  scope: CustomerScope | AdminScope,
  tx: Transaction,
  uploadIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(uploadIds)];
  // A job names at most 10 photos (one listing's before and after); a seller-wide change (P4-04's suspension) splits.
  for (let i = 0; i < ids.length; i += SYNC_BATCH)
    await writeOutbox(scope, tx, "images", "listing-photos", {
      uploadIds: ids.slice(i, i + SYNC_BATCH),
    });
}
