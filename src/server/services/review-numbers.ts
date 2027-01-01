import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { REVIEW_LISTING_IDS, REVIEW_SELLER_ID } from "@/server/auth/review-account";
import { listings } from "@/server/db/schema";
import type { Executor } from "@/server/repos/_base";
import { openField, type Sealed, sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";

/** One of Ofcom's numbers for drama use: it belongs to nobody and never connects. */
const SAMPLE_NUMBER = "+447700900123";

/** Opens with the keys this process holds, for this very listing, to the sample number. */
function isReadable(sealed: Sealed, listingId: string): boolean {
  try {
    return openField(fieldKeyring(), sealed, listingPhoneContext(listingId)) === SAMPLE_NUMBER;
  } catch {
    return false;
  }
}

/**
 * W7 (C-327, `docs/plans/review-account.md` A1): the review seller's number, so a reviewer can try the number reveal.
 * Sealed here because 0168 can't: the app encrypts a number for its own listing, and the keys never reach SQL. The
 * worker's refresh calls it every minute while the switch is on, with the rights and keys it already has for the key
 * rotation. Only the three sample listings, only while live, and only a number that is missing or doesn't open: one
 * under an old key that still opens is left to `pnpm keys:reencrypt`.
 */
export async function sealSampleNumbers(q: Executor): Promise<void> {
  const rows = await q
    .select({
      id: listings.id,
      ciphertext: listings.contactPhoneEnc,
      keyId: listings.contactPhoneKeyId,
    })
    .from(listings)
    .where(
      and(
        inArray(listings.id, [...REVIEW_LISTING_IDS]),
        eq(listings.sellerId, REVIEW_SELLER_ID),
        eq(listings.status, "active"),
      ),
    );
  for (const { id, ciphertext, keyId } of rows) {
    if (ciphertext && keyId && isReadable({ ciphertext, keyId }, id)) continue;
    const sealed = sealField(fieldKeyring(), SAMPLE_NUMBER, listingPhoneContext(id));
    await q
      .update(listings)
      .set({ contactPhoneEnc: sealed.ciphertext, contactPhoneKeyId: sealed.keyId })
      // Only over what was read, so a rotation's write in between isn't undone.
      .where(
        and(
          eq(listings.id, id),
          eq(listings.sellerId, REVIEW_SELLER_ID),
          sql`${listings.contactPhoneEnc} IS NOT DISTINCT FROM ${ciphertext}::text`,
        ),
      );
  }
}
