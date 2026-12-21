import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, lte, type SQL, sql } from "drizzle-orm";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { OfferStatus } from "@/lib/offers/rules";
import type { CustomerScope } from "@/server/authz/scope";
import { memberships, offerClaims, offers, privateOffers, shops } from "@/server/db/schema";
import { type Executor, ownedBy, withScope } from "./_base";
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
  /** DI-03: the shop's country code: the dates are on its clock. */
  country: string;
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
        country: shops.country,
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
  /** DI-03: the shop's country code: the end is on its clock. */
  country: string;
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
  const rows = await withScope(scope, (q) =>
    privateOffersOf(q, scope, now, eq(privateOffers.status, "sent"))
      .orderBy(asc(offers.endsAt), asc(offers.id))
      .limit(50),
  );
  return rows.map(({ status: _status, ...r }) => r);
}

/**
 * fix-qa-1212 Owner 2: one private offer of this customer's, as its notification opens it (`/offers/{id}`): running,
 * from a shop they're still a member of that lists offers, and not skipped. Null for anyone else (RLS + owner check),
 * so the page says the same "no longer available" as for an unknown id.
 */
export async function readOwnPrivateOffer(
  scope: CustomerScope,
  offerId: string,
  now: Date,
): Promise<(OwnPrivateOffer & { accepted: boolean }) | null> {
  const [row] = await withScope(scope, (q) =>
    privateOffersOf(
      q,
      scope,
      now,
      eq(privateOffers.offerId, offerId),
      inArray(privateOffers.status, ["sent", "accepted"]),
    ).limit(1),
  );
  if (!row) return null;
  const { status, ...offer } = row;
  return { ...offer, accepted: status === "accepted" };
}

function privateOffersOf(q: Executor, scope: CustomerScope, now: Date, ...extra: SQL[]) {
  return q
    .select({
      offerId: offers.id,
      shopName,
      country: shops.country,
      title: offers.title,
      description: offers.description,
      terms: offers.terms,
      endsAt: sql<Date>`${offers.endsAt}`.mapWith(offers.endsAt),
      status: privateOffers.status,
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
          inArray(shops.status, statusesFor("offer-listing")),
          eq(offers.status, "live"),
          lte(offers.startsAt, now),
          gt(offers.endsAt, now),
          ...extra,
        ),
      ),
    );
}
