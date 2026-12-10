"use server";

import { listingEditInput, listingInput, listingRef } from "@/lib/marketplace/listing";
import { defineAction } from "@/server/actionTemplate";
import {
  createListing,
  deleteListing,
  editListing,
  markListingSold,
  renewListing,
} from "@/server/services/listings";
import { requireMarketplaceCustomer } from "@/server/services/marketplace-gate";

/**
 * Marketplace listing actions (P4-01 plan §4, step D). Each one: the `marketplace` flag (off → NOT_FOUND), then a
 * customer account (staff and admin accounts refused), then a per-user burst limit that fails closed. Create also
 * takes one of today's 10 places (Redis, fail closed: 503 + Retry-After) inside the service. Owner-only changes on
 * someone else's listing answer NOT_FOUND and change nothing. No audit row: the listing row is its own record, and
 * the contact number must never reach an audit payload.
 */
const BURST = { max: 30, windowSec: 60, failMode: "closed" } as const;

export const createListingAction = defineAction({
  name: "market.listing.create",
  input: listingInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: BURST,
  handler: (input, scope) => createListing(scope, input),
});

export const editListingAction = defineAction({
  name: "market.listing.edit",
  input: listingEditInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: BURST,
  handler: (input, scope) => editListing(scope, input),
});

export const renewListingAction = defineAction({
  name: "market.listing.renew",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => renewListing(scope, listingId),
});

export const markListingSoldAction = defineAction({
  name: "market.listing.sold",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => markListingSold(scope, listingId),
});

export const deleteListingAction = defineAction({
  name: "market.listing.delete",
  input: listingRef,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: BURST,
  handler: ({ listingId }, scope) => deleteListing(scope, listingId),
});
