"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import type { ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  type ClaimCodeResult,
  claimOffer,
  confirmClaim,
  type ConfirmClaimResult,
  offerSoldOut,
  showClaimCode,
} from "@/server/services/offer-claims";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import { skipPrivateOffer } from "@/server/services/private-offers";

/**
 * Offer claims (P3-06, PRODUCT §8; SECURITY §6). The customer is the session user and the shop the session's role in it,
 * never the input. All limits fail closed. The confirm's guessing guard runs in the service, before any code lookup.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

/** Claims per user per day (SECURITY §6). */
const CLAIM_CALLS = { max: 20, windowSec: 24 * 60 * 60 } as const;
/** "Show code" per user per 15 min (as Redeem). */
const CODE_CALLS = { max: 10, windowSec: 15 * 60 } as const;
/** Confirm calls per team member per minute (the guessing guard is the real limit; this caps request load). */
const CONFIRM_CALLS = { max: 30, windowSec: 60 } as const;

const need = (tx: Transaction | undefined): Transaction => {
  if (!tx) throw new Error("claim actions run in a transaction");
  return tx;
};

export const claimOfferAction = defineAction({
  name: "offer-claims.claim",
  input: z.object({ offerId: uuid }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...CLAIM_CALLS, failMode: "closed" },
  transaction: true,
  handler: async ({ offerId }, scope, { tx, afterCommit }): Promise<ClaimCodeResult> => {
    const result = await claimOffer(scope, offerId, need(tx));
    // The last one went: the cached feed says "All claimed" at once.
    if (await offerSoldOut(scope, offerId, need(tx))) afterCommit(bumpOffersFeed);
    return result;
  },
});

/** Skips a private offer (Accept is `claimOfferAction`, so it shares the claim limit). */
export const skipPrivateOfferAction = defineAction({
  name: "offer-claims.skip-private",
  input: z.object({ offerId: uuid }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 60, windowSec: 60, failMode: "open" },
  transaction: true,
  handler: ({ offerId }, scope, { tx }) => skipPrivateOffer(scope, offerId, need(tx)),
});

export const showClaimCodeAction = defineAction({
  name: "offer-claims.show-code",
  input: z.object({ claimId: uuid }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { ...CODE_CALLS, failMode: "closed" },
  transaction: true,
  handler: ({ claimId }, scope, { tx }): Promise<ClaimCodeResult> =>
    showClaimCode(scope, claimId, need(tx)),
});

export const confirmClaimAction = defineAction({
  name: "offer-claims.confirm",
  // Bounded before normalising; the service turns anything that can't be a member ID or a code into one answer.
  input: z
    .object({ shopId: uuid, memberId: z.string().max(16), code: z.string().max(16) })
    .strict(),
  authorize: ({ shopId }, p): Promise<ShopScope> => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: {
    ...CONFIRM_CALLS,
    failMode: "closed",
    key: (input: { shopId: string }, scope: ShopScope) => `${input.shopId}:${scope.userId}`,
  },
  // Not one transaction: the service runs the guard, then the confirm in its own transaction.
  transaction: false,
  handler: async ({ memberId, code }, scope, { afterCommit }): Promise<ConfirmClaimResult> => {
    const result = await confirmClaim(scope, { memberId, code });
    afterCommit(() => {
      revalidatePath("/dashboard/requests");
    });
    return result;
  },
});
