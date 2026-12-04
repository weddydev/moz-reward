import "server-only";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { OfferStatus, StoredOfferAudience } from "@/lib/offers/rules";
import type { AdminScope, CustomerScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberships, offerClaims, offers, redemptionCodes, shops } from "@/server/db/schema";
import { inShop, ownedBy, withScope } from "./_base";

/**
 * Offer claims and their codes (P3-06, migration 0068; plan `docs/phases/P3-06-plan.md` §3). The database is the wall:
 * the claim guard holds stock, the per-customer limit and the audience, the codes guard who may make and confirm a code.
 */

const shopName = sql<string>`coalesce(${shops.tradingName}, ${shops.name})`;

export type ClaimableOffer = {
  id: string;
  shopId: string;
  shopName: string;
  shopStatus: ShopStatus;
  title: string;
  status: OfferStatus;
  audience: StoredOfferAudience;
  startsAt: Date | null;
  endsAt: Date | null;
};

const CLAIMABLE = {
  id: offers.id,
  shopId: offers.shopId,
  shopName,
  shopStatus: shops.status,
  title: offers.title,
  status: offers.status,
  audience: sql<StoredOfferAudience>`${offers.audience}`,
  startsAt: offers.startsAt,
  endsAt: offers.endsAt,
};

/** An offer the caller can see (RLS: live, or claimed by them; their 18+ answer and audience), or null. */
export async function readClaimableOffer(
  scope: CustomerScope,
  offerId: string,
  tx: Transaction,
): Promise<ClaimableOffer | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(CLAIMABLE)
        .from(offers)
        .innerJoin(shops, eq(shops.id, offers.shopId))
        .where(eq(offers.id, offerId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** Claims the offer for the caller's membership (the guard sets `seq`, the trigger counts the stock). */
export async function insertOwnClaim(
  scope: CustomerScope,
  row: { offerId: string; shopId: string; membershipId: string },
  tx: Transaction,
): Promise<string> {
  const [out] = await withScope(
    scope,
    (q) =>
      q
        .insert(offerClaims)
        .values({ ...row, seq: 1 })
        .returning({ id: offerClaims.id }),
    tx,
  );
  if (!out) throw new Error("insertOwnClaim: no row returned");
  return out.id;
}

/** Whether the offer's stock is used up, read in the claim's own transaction (the trigger has counted it). */
export async function readSoldOut(
  scope: CustomerScope,
  offerId: string,
  tx: Transaction,
): Promise<boolean> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          soldOut: sql<boolean>`coalesce(${offers.claimedCount} >= ${offers.stockLimit}, false)`,
        })
        .from(offers)
        .where(eq(offers.id, offerId))
        .limit(1),
    tx,
  );
  return row?.soldOut ?? false;
}

export type OwnClaim = {
  id: string;
  shopId: string;
  membershipId: string;
  confirmedAt: Date | null;
  /** Null when the offer was removed (or is no longer theirs to see). */
  offer: ClaimableOffer | null;
};

/** One of the caller's claims (null: not theirs or doesn't exist). */
export async function readOwnClaim(
  scope: CustomerScope,
  claimId: string,
  tx: Transaction,
): Promise<OwnClaim | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: offerClaims.id,
          offerId: offerClaims.offerId,
          shopId: offerClaims.shopId,
          membershipId: offerClaims.membershipId,
          confirmedAt: offerClaims.confirmedAt,
        })
        .from(offerClaims)
        .innerJoin(memberships, eq(memberships.id, offerClaims.membershipId))
        .where(ownedBy(memberships.userId, scope, eq(offerClaims.id, claimId)))
        .limit(1),
    tx,
  );
  if (!row) return null;
  const { offerId, ...claim } = row;
  return { ...claim, offer: await readClaimableOffer(scope, offerId, tx) };
}

/** Voids the claim's live code ("regenerated"); waits for a confirm that holds it. */
export async function voidOwnClaimCode(
  scope: CustomerScope,
  claimId: string,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(redemptionCodes)
        .set({ status: "voided", voidedAt: sql`now()`, voidReason: "regenerated" })
        .where(and(eq(redemptionCodes.offerClaimId, claimId), eq(redemptionCodes.status, "live"))),
    tx,
  );
}

/** Inserts a live claim code in a savepoint (a hash clash is retried); the guard sets its expiry to the offer's end. */
export async function insertOwnClaimCode(
  scope: CustomerScope,
  row: { shopId: string; membershipId: string; offerClaimId: string; codeHash: string },
  tx: Transaction,
): Promise<{ id: string; expiresAt: Date; serverNow: Date }> {
  return withScope(
    scope,
    (q) =>
      q.transaction(async (sp) => {
        const [out] = await sp
          .insert(redemptionCodes)
          .values({ ...row, expiresAt: sql`now()` })
          .returning({
            id: redemptionCodes.id,
            expiresAt: redemptionCodes.expiresAt,
            serverNow: sql<Date>`clock_timestamp()`.mapWith(redemptionCodes.createdAt),
          });
        if (!out) throw new Error("insertOwnClaimCode: no row returned");
        return out;
      }),
    tx,
  );
}

/** The scoped shop's current member with this member ID (the 0032 definer says whose it is), or null. */
export async function teamMembership(
  scope: ShopScope,
  memberId: MemberId,
): Promise<{ membershipId: string; userId: string } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ membershipId: memberships.id, userId: memberships.userId })
      .from(memberships)
      .where(
        inShop(
          memberships.shopId,
          scope,
          isNull(memberships.leftAt),
          sql`${memberships.userId} = (SELECT f.user_id FROM public.shop_member_by_member_id(${memberId}) f)`,
        ),
      )
      .limit(1),
  );
  return row ?? null;
}

/** That member's live claim codes a confirm could match now: the guessing guard's weight (plan §2). */
export async function countLiveClaimCodes(scope: ShopScope, membershipId: string): Promise<number> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(redemptionCodes)
      .innerJoin(offerClaims, eq(offerClaims.id, redemptionCodes.offerClaimId))
      .innerJoin(offers, eq(offers.id, offerClaims.offerId))
      .where(
        inShop(
          redemptionCodes.shopId,
          scope,
          eq(redemptionCodes.membershipId, membershipId),
          eq(redemptionCodes.status, "live"),
          eq(offers.status, "live"),
          gt(offers.endsAt, sql`clock_timestamp()`),
        ),
      ),
  );
  return row?.n ?? 0;
}

export type LockedClaimCode = {
  id: string;
  claimId: string;
  status: "live" | "voided" | "confirmed";
  voidReason: string | null;
};

/** The newest claim code with this hash in the shop, any status, locked (a parallel confirm waits here). */
export async function lockClaimCode(
  scope: ShopScope,
  codeHash: string,
  tx: Transaction,
): Promise<LockedClaimCode | null> {
  return withScope(
    scope,
    async (q) => {
      const [found] = await q
        .select({ id: redemptionCodes.id })
        .from(redemptionCodes)
        .where(
          inShop(
            redemptionCodes.shopId,
            scope,
            eq(redemptionCodes.codeHash, codeHash),
            sql`${redemptionCodes.offerClaimId} IS NOT NULL`,
          ),
        )
        .orderBy(desc(redemptionCodes.createdAt))
        .limit(1)
        .for("update");
      if (!found) return null;
      // The status may have changed while we waited for the lock: read it again.
      const [row] = await q
        .select({
          id: redemptionCodes.id,
          claimId: redemptionCodes.offerClaimId,
          status: redemptionCodes.status,
          voidReason: redemptionCodes.voidReason,
        })
        .from(redemptionCodes)
        .where(inShop(redemptionCodes.shopId, scope, eq(redemptionCodes.id, found.id)));
      return row?.claimId ? { ...row, claimId: row.claimId } : null;
    },
    tx,
  );
}

/** Locks the claim's offer for the confirm, then reads it: live right now, and what to say when it isn't. */
export async function lockClaimOffer(
  scope: ShopScope,
  claimId: string,
  tx: Transaction,
): Promise<{
  live: boolean;
  offerId: string;
  title: string;
  status: OfferStatus;
  ageRestricted: boolean;
} | null> {
  return withScope(
    scope,
    async (q) => {
      const locked = await q.execute<{ live: boolean }>(
        sql`SELECT public.lock_claim_offer(${claimId}) AS live`,
      );
      const [row] = await q
        .select({
          offerId: offers.id,
          title: offers.title,
          status: offers.status,
          ageRestricted: offers.ageRestricted,
        })
        .from(offerClaims)
        .innerJoin(offers, eq(offers.id, offerClaims.offerId))
        .where(inShop(offerClaims.shopId, scope, eq(offerClaims.id, claimId)));
      return row ? { ...row, live: [...locked][0]?.live === true } : null;
    },
    tx,
  );
}

/** The confirm, in the order the guards require: the code, then the claim. */
export async function confirmClaimCode(
  scope: ShopScope,
  code: { id: string; claimId: string },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    async (q) => {
      await q
        .update(redemptionCodes)
        .set({ status: "confirmed", confirmedBy: scope.userId, confirmedAt: sql`now()` })
        .where(inShop(redemptionCodes.shopId, scope, eq(redemptionCodes.id, code.id)));
      await q
        .update(offerClaims)
        .set({ confirmedAt: sql`now()`, confirmedBy: scope.userId })
        .where(inShop(offerClaims.shopId, scope, eq(offerClaims.id, code.claimId)));
    },
    tx,
  );
}

/** Removes a live or ended offer; null when there is none (unknown, a draft, or removed already). */
export async function removeOfferRow(
  scope: AdminScope,
  input: { offerId: string; reason: string },
  tx: Transaction,
): Promise<{ shopId: string } | null> {
  // admin-scope: the one offer this action removes (RLS `offers_admin_remove`: owner or moderator)
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(offers)
        .set({ status: "removed", removedAt: sql`now()`, removedReason: input.reason })
        .where(and(eq(offers.id, input.offerId), sql`${offers.status} IN ('live', 'ended')`))
        .returning({ shopId: offers.shopId }),
    tx,
  );
  return row ?? null;
}

export type LiveOfferRow = {
  id: string;
  title: string;
  description: string;
  shopName: string;
  shopCode: string;
  audience: StoredOfferAudience;
  endsAt: Date;
};

/** Published offers that haven't ended, newest first, for the admins who may remove them (RLS `offers_admin_read`). */
export async function listLiveOffers(
  scope: AdminScope,
  tx: Transaction,
  input: { pattern: string | null; limit: number },
): Promise<LiveOfferRow[]> {
  // admin-scope: every shop's live offers, inside the caller's audited adminRead
  return withScope(
    scope,
    (q) =>
      q
        .select({
          id: offers.id,
          title: offers.title,
          description: offers.description,
          shopName,
          shopCode: shops.shopCode,
          audience: sql<StoredOfferAudience>`${offers.audience}`,
          endsAt: sql<Date>`${offers.endsAt}`.mapWith(offers.endsAt),
        })
        .from(offers)
        .innerJoin(shops, eq(shops.id, offers.shopId))
        .where(
          and(
            eq(offers.status, "live"),
            gt(offers.endsAt, sql`now()`),
            input.pattern
              ? sql`(${offers.title} ILIKE ${input.pattern} OR ${shopName} ILIKE ${input.pattern} OR ${shops.shopCode} ILIKE ${input.pattern})`
              : undefined,
          ),
        )
        .orderBy(desc(offers.startsAt), desc(offers.id))
        .limit(input.limit),
    tx,
  );
}
