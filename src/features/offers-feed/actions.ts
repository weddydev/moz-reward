"use server";

import type { LngLat } from "@/lib/geo";
import { type FeedPage, normaliseSearch } from "@/lib/offers/feed";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { type CustomerScope, type PublicScope, publicScope } from "@/server/authz/scope";
import { lookupPostcodePrivately } from "@/server/integrations/postcodes";
import {
  loadFeed,
  loadNearMe,
  loadSavedIds,
  saveOffer,
  type Viewer,
} from "@/server/services/offers-feed";
import { moreOffersInput, nearMeInput, saveOfferInput } from "./input";

/**
 * The public offers feed's actions (P3-05, PRODUCT §8). Reads are open to visitors; a signed-in caller sees what
 * their account may see. A location arrives in the request body only and is dropped after the query.
 */
const VISITOR = publicScope("P3-05: the public offers feed's actions");
const anyone = (_: unknown, p: Principal | null): Promise<CustomerScope | PublicScope> =>
  p ? requireCustomer(p) : Promise.resolve(VISITOR);
const viewerOf = (scope: CustomerScope | PublicScope): Viewer =>
  scope.kind === "customer" ? scope : null;

export type FeedAnswer = FeedPage & { savedIds: string[] };

const withSaved = async (viewer: Viewer, page: FeedPage): Promise<FeedAnswer> => ({
  ...page,
  savedIds: await loadSavedIds(viewer, page.cards),
});

export const moreOffersAction = defineAction({
  name: "offers-feed.more",
  public: true,
  input: moreOffersInput,
  authorize: anyone,
  rateLimit: { max: 120, windowSec: 60, failMode: "open" },
  handler: async (input, scope): Promise<FeedAnswer> => {
    const viewer = viewerOf(scope);
    return withSaved(
      viewer,
      await loadFeed(viewer, { ...input, search: normaliseSearch(input.search) }),
    );
  },
});

export type NearMeAnswer =
  | ({ kind: "found"; centre: LngLat } & FeedAnswer)
  | { kind: "not_found" | "invalid" | "unavailable" };

export const nearMeAction = defineAction({
  name: "offers-feed.near",
  public: true,
  input: nearMeInput,
  authorize: anyone,
  // A public read (SECURITY §6): open when Redis is down; postcodes.io's own 3 s timeout still bounds it.
  rateLimit: { max: 60, windowSec: 60 * 10, failMode: "open" },
  handler: async ({ from, ...input }, scope): Promise<NearMeAnswer> => {
    let centre: LngLat;
    if ("postcode" in from) {
      const r = await lookupPostcodePrivately(from.postcode);
      if (r.kind !== "found") return { kind: r.kind };
      centre = { lat: r.result.lat, lng: r.result.lng };
    } else {
      centre = from;
    }
    const viewer = viewerOf(scope);
    const page = await loadNearMe(viewer, centre, {
      ...input,
      search: normaliseSearch(input.search),
    });
    return { kind: "found", centre, ...(await withSaved(viewer, page)) };
  },
});

export const saveOfferAction = defineAction({
  name: "offers-feed.save",
  input: saveOfferInput,
  authorize: (_, p) => requireCustomer(p),
  rateLimit: { max: 60, windowSec: 60, failMode: "open" },
  handler: (input, scope) => saveOffer(scope, input),
});
