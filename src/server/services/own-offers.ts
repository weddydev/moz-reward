import "server-only";
import { type ClaimState, claimState, type ClaimStep, claimStep } from "@/lib/offers/claims";
import type { OfferCard } from "@/lib/offers/feed";
import { planAllows } from "@/lib/plan-state";
import type { CustomerScope } from "@/server/authz/scope";
import {
  listOwnClaims,
  listOwnPrivateOffers,
  type OwnClaimRow,
  type OwnPrivateOffer,
  readOwnClaimFacts,
} from "@/server/repos/own-offers";
import { ownMemberId } from "@/server/repos/profiles";
import { loadSavedOffers } from "./offers-feed";

/** The customer's side of claims (P3-06 step E): what an offer's page offers them, and their saved offers page. */
export type ClaimPanel = { step: ClaimStep; memberId: string | null };

export async function loadClaimPanel(
  scope: CustomerScope,
  offerId: string,
): Promise<ClaimPanel | null> {
  const [facts, memberId] = await Promise.all([
    readOwnClaimFacts(scope, offerId),
    ownMemberId(scope),
  ]);
  if (!facts) return null;
  const { shopStatus, ...rest } = facts;
  return { step: claimStep({ ...rest, open: planAllows("offer-claim", shopStatus) }), memberId };
}

/** Claims listed (the newest). */
const CLAIMS_MAX = 50;

export type MyOffers = {
  memberId: string | null;
  saved: OfferCard[];
  claims: (OwnClaimRow & { state: ClaimState })[];
  privateOffers: OwnPrivateOffer[];
};

export async function loadMyOffers(
  scope: CustomerScope,
  now: Date = new Date(),
): Promise<MyOffers> {
  const [memberId, saved, claims, privateOffers] = await Promise.all([
    ownMemberId(scope),
    loadSavedOffers(scope, now),
    listOwnClaims(scope, CLAIMS_MAX),
    listOwnPrivateOffers(scope, now),
  ]);
  return {
    memberId,
    saved,
    claims: claims.map((c) => ({ ...c, state: claimState(c, now) })),
    privateOffers,
  };
}
