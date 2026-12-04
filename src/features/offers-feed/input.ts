import { z } from "zod";
import { FEED_CATEGORIES, type FeedCategory, SEARCH_MAX } from "@/lib/offers/feed";

const categories = Object.keys(FEED_CATEGORIES) as [FeedCategory, ...FeedCategory[]];

const query = {
  search: z.string().max(SEARCH_MAX).nullable(),
  category: z.enum(categories).nullable(),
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
      z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict(),
      z.object({ postcode: z.string().trim().min(1).max(10) }).strict(),
    ]),
  })
  .strict();

export const saveOfferInput = z.object({ offerId: z.uuid(), saved: z.boolean() }).strict();
