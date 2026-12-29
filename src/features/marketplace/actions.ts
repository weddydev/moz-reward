"use server";

import {
  listingEditInput,
  listingInput,
  listingPhoneHiddenInput,
  listingRef,
} from "@/lib/marketplace/listing";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { type CustomerScope, type PublicScope, publicScope } from "@/server/authz/scope";
import {
  blockSeller,
  findNearListings,
  loadMarketFeed,
  type MarketViewer,
  unblockSeller,
} from "@/server/services/listing-reads";
import {
  createListing,
  deleteListing,
  editListing,
  markListingSold,
  renewListing,
  setListingPhoneHidden,
} from "@/server/services/listings";
import {
  assertMarketOpen,
  assertMarketplaceOn,
  type MarketAction,
  requireMarketplaceCustomer,
} from "@/server/services/marketplace-gate";
import {
  blockSellerInput,
  moreListingsInput,
  nearListingsInput,
  unblockSellerInput,
} from "./input";

/**
 * Marketplace listing actions (P4-01 plan §4, step D). Each one: the `marketplace` flag (off → NOT_FOUND), then a
 * customer account (staff and admin accounts refused) that passes its gate in `MARKET_GATES` (IC-4), then a per-user burst limit that fails closed. Create also
 * takes one of today's 10 places (Redis, fail closed: 503 + Retry-After) inside the service. Owner-only changes on
 * someone else's listing answer NOT_FOUND and change nothing. No audit row: the listing row is its own record, and
 * the contact number must never reach an audit payload.
 */
const BURST = { max: 30, windowSec: 60, failMode: "closed" } as const;

export const createListingAction = defineAction({
  name: "market.listing.create",
  input: listingInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.create"),
  rateLimit: BURST,
  handler: (input, scope) => createListing(scope, input),
});

export const editListingAction = defineAction({
  name: "market.listing.edit",
  input: listingEditInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.edit"),
  rateLimit: BURST,
  handler: (input, scope) => editListing(scope, input),
});

export const renewListingAction = defineAction({
  name: "market.listing.renew",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.renew"),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => renewListing(scope, listingId),
});

export const markListingSoldAction = defineAction({
  name: "market.listing.sold",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.sold"),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => markListingSold(scope, listingId),
});

export const deleteListingAction = defineAction({
  name: "market.listing.delete",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.delete"),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => deleteListing(scope, listingId),
});

/** P4-03 (plan §5.1): My listings' hide/show switch; the owner only, an open listing only (version unchanged). */
export const setListingPhoneHiddenAction = defineAction({
  name: "market.listing.phone_hidden",
  input: listingPhoneHiddenInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.listing.phone_hidden"),
  rateLimit: BURST,
  handler: (input, scope) => setListingPhoneHidden(scope, input),
});

// ── reads and blocks (step E) ───────────────────────────────────────────────────────────────────────────────

const VISITOR = publicScope("P4-01: the Market's public reads (live listings for everyone)");

/** Reads: the flag first (off → NOT_FOUND), then a visitor, or any signed-in account as a customer (IC-4's gate). */
async function anyone(
  p: Principal | null,
  action: MarketAction,
): Promise<CustomerScope | PublicScope> {
  await assertMarketplaceOn();
  if (!p) return VISITOR;
  const scope = await requireCustomer(p);
  await assertMarketOpen(scope, action);
  return scope;
}

const viewerOf = (scope: CustomerScope | PublicScope): MarketViewer =>
  scope.kind === "customer" ? scope : null;

export const moreListingsAction = defineAction({
  name: "market.listings.more",
  public: true,
  input: moreListingsInput,
  authorize: (_input, p) => anyone(p, "market.listings.more"),
  // Public reads (plan §4): 300 a minute per IP (per user when signed in), open when Redis is down.
  rateLimit: { max: 300, windowSec: 60, failMode: "open" },
  handler: (input, scope) => loadMarketFeed(viewerOf(scope), input),
});

export const nearListingsAction = defineAction({
  name: "market.listings.near",
  public: true,
  input: nearListingsInput,
  authorize: (_input, p) => anyone(p, "market.listings.near"),
  // Each call asks postcodes.io (3 s timeout): the P3-05 near-me limit, open when Redis is down.
  rateLimit: { max: 60, windowSec: 60 * 10, failMode: "open" },
  handler: ({ place, ...query }, scope) => findNearListings(viewerOf(scope), place, query),
});

export const blockSellerAction = defineAction({
  name: "market.seller.block",
  input: blockSellerInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.seller.block"),
  rateLimit: BURST,
  handler: (input, scope) => blockSeller(scope, input),
});

export const unblockSellerAction = defineAction({
  name: "market.seller.unblock",
  input: unblockSellerInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p, "market.seller.unblock"),
  rateLimit: BURST,
  handler: ({ sellerCode }, scope) => unblockSeller(scope, sellerCode),
});
