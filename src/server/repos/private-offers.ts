import "server-only";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { OfferSegment } from "@/lib/offers/rules";
import type { CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberships, offers, privateOffers, privateOfferTargets } from "@/server/db/schema";
import { inShop, withScope } from "./_base";
import type { PrivateOfferDelivery } from "./marketing";

/**
 * Private offers (P3-06, migration 0068). The shop writes the offer and what it asked for; only the send job writes
 * recipients, and only the recipient reads and decides theirs.
 */
export type PrivateOfferTarget = { membershipId: string } | { segment: OfferSegment };

export type PrivateOfferRow = {
  id: string;
  title: string;
  description: string;
  terms: string | null;
  startsAt: Date;
  endsAt: Date;
  ageRestricted: boolean;
};

/** Is this a current member of the scoped shop? */
export async function isCurrentMember(
  scope: ShopScope,
  membershipId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ id: memberships.id })
        .from(memberships)
        .where(
          inShop(
            memberships.shopId,
            scope,
            eq(memberships.id, membershipId),
            isNull(memberships.leftAt),
          ),
        )
        .limit(1),
    tx,
  );
  return rows.length === 1;
}

export async function insertPrivateOffer(
  scope: ShopScope,
  row: PrivateOfferRow,
  target: PrivateOfferTarget,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    async (q) => {
      await q.insert(offers).values({
        ...row,
        shopId: scope.shopId,
        kind: "shop",
        status: "live",
        audience: "private",
        createdBy: scope.userId,
      });
      await q
        .insert(privateOfferTargets)
        .values({ offerId: row.id, shopId: scope.shopId, ...target });
    },
    tx,
  );
}

/** What the job delivers: a live private offer of this shop that hasn't ended, with its target; else null. */
export async function readDelivery(
  scope: SystemScope,
  input: { offerId: string; shopId: string },
  now: Date,
): Promise<PrivateOfferDelivery | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        ageRestricted: offers.ageRestricted,
        membershipId: privateOfferTargets.membershipId,
        segment: sql<OfferSegment | null>`${privateOfferTargets.segment}`,
        // P3-07: a P3-10 suggestion's offer names its kind (the suggestion row points at the offer it sent).
        origin: sql<"birthday" | "winback" | null>`(SELECT s.kind FROM suggestions s
                                                    WHERE s.offer_id = ${offers.id} LIMIT 1)`,
      })
      .from(privateOfferTargets)
      .innerJoin(offers, eq(offers.id, privateOfferTargets.offerId))
      .where(
        and(
          eq(offers.id, input.offerId),
          eq(offers.shopId, input.shopId),
          eq(offers.status, "live"),
          gt(offers.endsAt, now),
        ),
      )
      .limit(1),
  );
  if (!row) return null;
  const { ageRestricted, membershipId, segment, origin } = row;
  const target = membershipId ? { membershipId } : segment ? { segment } : null;
  return target && { ...input, ageRestricted, origin, target };
}

export type PrivateOfferStatus = "sent" | "accepted" | "skipped";

/** Accepts or skips the caller's undecided private offer; returns its status before (null: not theirs). */
export async function decideOwnPrivateOffer(
  scope: CustomerScope,
  key: { offerId: string; membershipId: string },
  status: "accepted" | "skipped",
  tx: Transaction,
): Promise<PrivateOfferStatus | null> {
  const mine = and(
    eq(privateOffers.offerId, key.offerId),
    eq(privateOffers.membershipId, key.membershipId),
  );
  return withScope(
    scope,
    async (q) => {
      // The caller holds its membership's lock, so two devices take turns.
      const [row] = await q
        .select({ status: privateOffers.status })
        .from(privateOffers)
        .where(mine)
        .limit(1);
      if (row?.status === "sent")
        await q
          .update(privateOffers)
          .set({ status, decidedAt: sql`now()` })
          .where(mine);
      return row?.status ?? null;
    },
    tx,
  );
}
