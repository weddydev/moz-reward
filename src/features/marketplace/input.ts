import { z } from "zod";
import { cursorText } from "@/lib/marketplace/cursor";
import { MARKET_SEARCH_MAX } from "@/lib/marketplace/feed";

/**
 * The Market's read and block inputs (P4-01 step E). The search is cut to its limit by the service (a longer paste
 * still searches); the category is a slug the service checks against the content setting; the cursor is opaque.
 */
const query = {
  search: z
    .string()
    .max(MARKET_SEARCH_MAX * 4)
    .nullable(),
  category: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .nullable(),
  cursor: cursorText.nullable(),
};

export const moreListingsInput = z.object(query).strict();

/** Near me: what the buyer typed (a postcode district or a full postcode), in the POST body only. */
export const nearListingsInput = z
  .object({ ...query, place: z.string().trim().min(1).max(10) })
  .strict();

const sellerCode = z.string().regex(/^[0-9a-hjkmnp-tv-z]{12}$/);

/** Block from a listing or a profile: exactly one of the two. */
export const blockSellerInput = z.union([
  z.object({ listingId: z.uuid() }).strict(),
  z.object({ sellerCode }).strict(),
]);

export const unblockSellerInput = z.object({ sellerCode }).strict();
