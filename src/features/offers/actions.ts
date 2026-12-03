"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import {
  createOffer,
  deleteDraft,
  endOfferEarly,
  publishOffer,
  updateOffer,
} from "@/server/services/offers";
import { createOfferInput, offerIdInput, updateOfferInput } from "./input";

/**
 * The offer actions (P3-04, PRODUCT §2, §8). The shop's team passes `requireShopRole`; the service then lets
 * only the owner or staff with "Can manage offers" (read live) through, and RLS + `offers_guard` repeat it. Every
 * write but End early checks the plan (C-137). Each runs in one transaction with its audit row. Fails closed when
 * Redis is down: offers reach customers.
 */

const TEAM = ["owner", "staff"] as const;
const team = ({ shopId }: { shopId: string }, p: Parameters<typeof requireShopRole>[2]) =>
  requireShopRole(shopId, [...TEAM], p);
const LIMIT = { max: 60, windowSec: 60, failMode: "closed" } as const;

const need = <T>(tx: T | undefined): T => {
  if (!tx) throw new Error("offer actions run in a transaction");
  return tx;
};

export const createOfferAction = defineAction({
  name: "offers.create",
  input: createOfferInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ shopId: _shop, ...input }, scope, { tx, ip }) =>
    createOffer(scope, { ...input, ip }, need(tx)),
});

export const updateOfferAction = defineAction({
  name: "offers.update",
  input: updateOfferInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ shopId: _shop, ...input }, scope, { tx, ip }) =>
    updateOffer(scope, { ...input, ip }, need(tx)),
});

export const publishOfferAction = defineAction({
  name: "offers.publish",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip }) => publishOffer(scope, { offerId, ip }, need(tx)),
});

export const endOfferEarlyAction = defineAction({
  name: "offers.end-early",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip }) => endOfferEarly(scope, { offerId, ip }, need(tx)),
});

export const deleteDraftOfferAction = defineAction({
  name: "offers.delete-draft",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip }) => deleteDraft(scope, { offerId, ip }, need(tx)),
});
