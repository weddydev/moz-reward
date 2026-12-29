import { z } from "zod";
import { COUNTRY_CODES } from "@/lib/countries";
import { coarsePosition } from "@/lib/geo";
import { FEED_CATEGORIES, type FeedCategory, SEARCH_MAX } from "@/lib/offers/feed";

const categories = Object.keys(FEED_CATEGORIES) as [FeedCategory, ...FeedCategory[]];

const query = {
  search: z.string().max(SEARCH_MAX).nullable(),
  category: z.enum(categories).nullable(),
  /** IC-2: the page's country; missing on a page opened before the release, null while only the UK is on. */
  country: z.enum(COUNTRY_CODES).nullish(),
  after: z
    .object({ n: z.string().regex(/^\d{1,16}$/), id: z.uuid() })
    .strict()
    .nullable(),
};

export const moreOffersInput = z.object(query).strict();

/** A position from the browser, or a postcode: used for this one query, never stored, logged or cached. */
export const nearMeInput = z
  .object({
    ...query,
    // Whole metres within the search radius (an `int` in the query).
    after: z
      .object({ n: z.string().regex(/^\d{1,5}$/), id: z.uuid() })
      .strict()
      .nullable(),
    from: z.union([
      // Rounded to 3 decimals here too (the browser already sends it so): a modified client can't send full
      // precision (P3-14 security review L1; SECURITY data minimisation).
      z
        .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })
        .strict()
        .transform(coarsePosition),
      z.object({ postcode: z.string().trim().min(1).max(10) }).strict(),
    ]),
  })
  .strict();

export const saveOfferInput = z.object({ offerId: z.uuid(), saved: z.boolean() }).strict();
