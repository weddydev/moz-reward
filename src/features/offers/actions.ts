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
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import { privateOfferSent, sendPrivateOffer } from "@/server/services/private-offers";
import { renderBannerUpload } from "@/server/services/uploads";
import {
  createOfferInput,
  offerIdInput,
  privateOfferInput,
  renderBannerInput,
  updateOfferInput,
} from "./input";

/**
 * The offer actions (P3-04, PRODUCT §2, §8). The shop's team passes `requireShopRole`; the service then lets
 * only the owner or staff with "Can manage offers" (read live) through, and RLS + `offers_guard` repeat it. Every
 * write but End early checks the plan (C-137). Each runs in one transaction with its audit row. Fails closed when
 * Redis is down: offers reach customers. A change refreshes the customers' feed after its commit (P3-05).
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
  handler: ({ shopId: _shop, ...input }, scope, { tx, ip, afterCommit }) => {
    afterCommit(bumpOffersFeed);
    return createOffer(scope, { ...input, ip }, need(tx));
  },
});

export const updateOfferAction = defineAction({
  name: "offers.update",
  input: updateOfferInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ shopId: _shop, ...input }, scope, { tx, ip, afterCommit }) => {
    afterCommit(bumpOffersFeed);
    return updateOffer(scope, { ...input, ip }, need(tx));
  },
});

export const publishOfferAction = defineAction({
  name: "offers.publish",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip, afterCommit }) => {
    afterCommit(bumpOffersFeed);
    return publishOffer(scope, { offerId, ip }, need(tx));
  },
});

export const endOfferEarlyAction = defineAction({
  name: "offers.end-early",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip, afterCommit }) => {
    afterCommit(bumpOffersFeed);
    return endOfferEarly(scope, { offerId, ip }, need(tx));
  },
});

export const deleteDraftOfferAction = defineAction({
  name: "offers.delete-draft",
  input: offerIdInput,
  authorize: team,
  rateLimit: LIMIT,
  transaction: true,
  handler: ({ offerId }, scope, { tx, ip }) => deleteDraft(scope, { offerId, ip }, need(tx)),
});

/**
 * P3-04 step C: renders the builder's banner (an `offer_banner` upload made by the worker). Same people and plan
 * rule as an offer write; renders cost CPU, so the limit is the upload issue's (30 per 10 min per user).
 */
export const renderBannerAction = defineAction({
  name: "offers.render-banner",
  input: renderBannerInput,
  authorize: team,
  rateLimit: { max: 30, windowSec: 600, failMode: "closed" },
  transaction: true,
  handler: ({ spec }, scope, { tx }) => renderBannerUpload(scope, spec, need(tx)),
});

/**
 * P3-06: a private offer to one member or a segment. The answer never says who received it (that would reveal consent,
 * mute and 18+ state).
 */
export const sendPrivateOfferAction = defineAction({
  name: "offers.send-private",
  input: privateOfferInput,
  authorize: team,
  rateLimit: { max: 30, windowSec: 600, failMode: "closed" },
  transaction: true,
  handler: async ({ shopId: _shop, ...input }, scope, { tx, ip }) => {
    await sendPrivateOffer(scope, { ...input, ip }, need(tx));
    return { message: await privateOfferSent(scope, need(tx)) };
  },
});
