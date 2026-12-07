import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { OfferStatus } from "@/lib/offers/rules";
import type { CustomerScope } from "@/server/authz/scope";
import { memberships, offerClaims, offers, privateOffers, shops } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";
import { statusesFor } from "./offers-feed";

/** What a customer reads of their own claims and private offers (P3-06 step E). RLS holds the same rules. */
const shopName = sql<string>`coalesce(${shops.tradingName}, ${shops.name})`;

export type OwnClaimFacts = {
  shopStatus: ShopStatus;
  perCustomer: number;
  stockLimit: number | null;
  claimedCount: number;
  member: boolean;
  claims: { id: string; confirmed: boolean }[];
};

/** One offer as this customer stands with it, or null when they can't see it. */
export async function readOwnClaimFacts(
  scope: CustomerScope,
  offerId: string,
): Promise<OwnClaimFacts | null> {
  return withScope(scope, async (q) => {
    const [offer] = await q
      .select({
        shopId: offers.shopId,
        shopStatus: shops.status,
        perCustomer: offers.claimsPerCustomer,
        stockLimit: offers.stockLimit,
        claimedCount: offers.claimedCount,
      })
      .from(offers)
      .innerJoin(shops, eq(shops.id, offers.shopId))
      .where(eq(offers.id, offerId))
      .limit(1);
    if (!offer) return null;
    const { shopId, ...facts } = offer;
    const current = await q
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        ownedBy(
          memberships.userId,
          scope,
          eq(memberships.shopId, shopId),
          isNull(memberships.leftAt),
        ),
      )
      .limit(1);
    const claims = await q
      .select({ id: offerClaims.id, confirmedAt: offerClaims.confirmedAt })
      .from(offerClaims)
      .innerJoin(memberships, eq(memberships.id, offerClaims.membershipId))
      .where(ownedBy(memberships.userId, scope, eq(offerClaims.offerId, offerId)))
      .orderBy(asc(offerClaims.seq));
    return {
      ...facts,
      member: current.length > 0,
      claims: claims.map((c) => ({ id: c.id, confirmed: c.confirmedAt !== null })),
    };
  });
}

export type OwnClaimRow = {
  id: string;
  offerId: string;
  shopName: string;
  confirmedAt: Date | null;
  member: boolean;
  /** Null once the offer was removed (RLS hides it). */
  offer: { title: string; status: OfferStatus; endsAt: Date | null } | null;
};

/** The customer's newest claims. */
export async function listOwnClaims(scope: CustomerScope, limit: number): Promise<OwnClaimRow[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({
        id: offerClaims.id,
        offerId: offerClaims.offerId,
        shopName,
        confirmedAt: offerClaims.confirmedAt,
        leftAt: memberships.leftAt,
        title: offers.title,
        status: offers.status,
        endsAt: offers.endsAt,
      })
      .from(offerClaims)
      .innerJoin(memberships, eq(memberships.id, offerClaims.membershipId))
      .innerJoin(shops, eq(shops.id, offerClaims.shopId))
      .leftJoin(offers, eq(offers.id, offerClaims.offerId))
      .where(ownedBy(memberships.userId, scope))
      .orderBy(desc(offerClaims.createdAt), desc(offerClaims.id))
      .limit(limit),
  );
  return rows.map(({ leftAt, title, status, endsAt, ...r }) => ({
    ...r,
    member: leftAt === null,
    offer: title !== null && status !== null ? { title, status, endsAt } : null,
  }));
}

export type OwnPrivateOffer = {
  offerId: string;
  shopName: string;
  title: string;
  description: string;
  terms: string | null;
  endsAt: Date;
};

/**
 * Private offers waiting for this customer's answer: running, from shops they're a member of whose state still lists
 * offers (PRODUCT §15: a suspended or closed shop's would show Accept, then refuse), soonest end first.
 */
export async function listOwnPrivateOffers(
  scope: CustomerScope,
  now: Date,
): Promise<OwnPrivateOffer[]> {
  return withScope(scope, (q) =>
    q
      .select({
        offerId: offers.id,
        shopName,
        title: offers.title,
        description: offers.description,
        terms: offers.terms,
        endsAt: sql<Date>`${offers.endsAt}`.mapWith(offers.endsAt),
      })
      .from(privateOffers)
      .innerJoin(memberships, eq(memberships.id, privateOffers.membershipId))
      .innerJoin(offers, eq(offers.id, privateOffers.offerId))
      .innerJoin(shops, eq(shops.id, privateOffers.shopId))
      .where(
        ownedBy(
          memberships.userId,
          scope,
          and(
            isNull(memberships.leftAt),
            eq(privateOffers.status, "sent"),
            inArray(shops.status, statusesFor("offer-listing")),
            eq(offers.status, "live"),
            lte(offers.startsAt, now),
            gt(offers.endsAt, now),
          ),
        ),
      )
      .orderBy(asc(offers.endsAt), asc(offers.id))
      .limit(50),
  );
}
