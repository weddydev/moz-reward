import "server-only";
import { eq, sql } from "drizzle-orm";
import type { RevealOutcome } from "@/lib/marketplace/reveal";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { listings } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * P4-03 reveal number (plan `docs/phases/P4-03-plan.md` §3, §9 MUST 1; migration 0126). `listing_reveal` (owner
 * moz_reveal) decides every wall and writes the log row; the web role has no grant on `listing_reveals` and no read of
 * the sealed number. Only `ok` carries the ciphertext and its key id.
 */
export type SealedReveal = {
  outcome: RevealOutcome;
  phoneEnc: string | null;
  phoneKeyId: string | null;
};

/**
 * Runs the definer inside the caller's transaction: the caller opens the number before COMMIT, so a number that
 * can't be opened rolls the log row back with it (§9 MUST 1). `revealId` is the new row's id.
 */
export async function revealListingSealed(
  scope: CustomerScope,
  listingId: string,
  revealId: string,
  tx: Transaction,
): Promise<SealedReveal> {
  // IC-4: a listing not in pounds is shown to nobody, so its number isn't either (the definer doesn't know currencies).
  const [listing] = await withScope(
    scope,
    (q) =>
      q.select({ currency: listings.currency }).from(listings).where(eq(listings.id, listingId)),
    tx,
  );
  if (listing && listing.currency !== "GBP")
    return { outcome: "not_found", phoneEnc: null, phoneKeyId: null };
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: RevealOutcome; phone_enc: string | null; phone_key_id: string | null }>(
        sql`SELECT outcome, phone_enc, phone_key_id FROM public.listing_reveal(${listingId}::uuid, ${revealId}::uuid)`,
      ),
    tx,
  );
  if (!row) throw new Error("listing_reveal returned no row");
  return { outcome: row.outcome, phoneEnc: row.phone_enc, phoneKeyId: row.phone_key_id };
}
