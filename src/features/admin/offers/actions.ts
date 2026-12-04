"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { OFFER_REMOVERS, REMOVE_REASON, removeOffer } from "@/server/services/offer-claims";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";

/**
 * An admin owner or moderator removes a misleading offer (P3-06, PRODUCT §16). The service checks the role again and
 * the database lets an admin change nothing else on an offer (0068).
 */
export const removeOfferAction = defineAction({
  name: "admin-offers.remove",
  input: z
    .object({
      offerId: z.uuid().transform((id) => id.toLowerCase()),
      // A loose ceiling only: the service gives the reason's length rule its own message.
      reason: z.string().max(REMOVE_REASON.max * 4),
    })
    .strict(),
  authorize: (_input, p) => requireAdminRole(OFFER_REMOVERS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  transaction: true,
  handler: (input, scope, { tx, ip, afterCommit }) => {
    if (!tx) throw new Error("admin-offers.remove runs in a transaction");
    afterCommit(bumpOffersFeed);
    return removeOffer(scope, { ...input, ip }, tx);
  },
});
