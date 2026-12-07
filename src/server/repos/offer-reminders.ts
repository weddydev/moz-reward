import "server-only";
import { and, asc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { RemindableOffer } from "@/lib/offers/reminders";
import type { OfferSegment } from "@/lib/offers/rules";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { offers, savedOffers } from "@/server/db/schema";
import { withScope } from "./_base";
import { inSegment } from "./marketing";

/** Saved offers awaiting their reminder (P3-06; the job's reads and its once-only stamp). */
export type SavedKey = { userId: string; offerId: string };
export type SavedReminder = SavedKey & {
  savedAt: Date;
  shopId: string;
  ageRestricted: boolean;
  /** A segment offer's segment: only savers still in it are reminded (null: any audience but a segment). */
  segment: OfferSegment | null;
  offer: RemindableOffer;
};

/**
 * A page of unreminded saves of live offers ending before `until`, after the key `after`. A sold-out offer, or one
 * the saver has claimed as often as it allows, is left out (and stays unstamped: a stock rise still reminds).
 */
export async function savedEndingSoon(
  scope: SystemScope,
  page: { now: Date; until: Date; after: SavedKey | null; limit: number },
): Promise<SavedReminder[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({
        userId: savedOffers.userId,
        offerId: savedOffers.offerId,
        savedAt: savedOffers.createdAt,
        shopId: offers.shopId,
        ageRestricted: offers.ageRestricted,
        segment: sql<OfferSegment | null>`CASE WHEN ${offers.audience}::text = 'segment'
                                               THEN ${offers.audienceSegment}::text END`,
        kind: offers.kind,
        startsAt: offers.startsAt,
        endsAt: offers.endsAt,
      })
      .from(savedOffers)
      .innerJoin(offers, eq(offers.id, savedOffers.offerId))
      .where(
        and(
          isNull(savedOffers.remindedAt),
          eq(offers.status, "live"),
          gt(offers.endsAt, page.now),
          lte(offers.endsAt, page.until),
          sql`(${offers.stockLimit} IS NULL OR ${offers.claimedCount} < ${offers.stockLimit})`,
          sql`(SELECT count(*) FROM offer_claims c JOIN memberships m ON m.id = c.membership_id
                WHERE c.offer_id = ${offers.id} AND m.user_id = ${savedOffers.userId}) < ${offers.claimsPerCustomer}`,
          page.after
            ? sql`(${savedOffers.offerId}, ${savedOffers.userId}) > (${page.after.offerId}::uuid, ${page.after.userId}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(savedOffers.offerId), asc(savedOffers.userId))
      .limit(page.limit),
  );
  return rows.flatMap(({ kind, startsAt, endsAt, ...r }) =>
    startsAt && endsAt ? [{ ...r, offer: { kind, startsAt, endsAt } }] : [],
  );
}

/** Stamps these saves of one offer; returns the users stamped now (a parallel run gets none of them). */
export async function stampReminded(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
  userIds: readonly string[],
  now: Date,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(savedOffers)
        .set({ remindedAt: now })
        .where(
          and(
            eq(savedOffers.offerId, offerId),
            sql`${savedOffers.userId} = ANY (${sql.param([...userIds])}::uuid[])`,
            isNull(savedOffers.remindedAt),
          ),
        )
        .returning({ userId: savedOffers.userId }),
    tx,
  );
  return rows.map((r) => r.userId);
}

/** Of these users, the current members of the shop in `segment` now (the Customers page's rules, as at send). */
export async function inOfferSegment(
  scope: SystemScope,
  tx: Transaction,
  input: { shopId: string; segment: OfferSegment; userIds: readonly string[]; now: Date },
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string }>(sql`
        SELECT m.user_id FROM memberships m
         WHERE m.shop_id = ${input.shopId}::uuid AND m.left_at IS NULL
           AND m.user_id = ANY (${sql.param([...input.userIds])}::uuid[])
           AND ${inSegment(input.segment, input.shopId, input.now)}`),
    tx,
  );
  return [...rows].map((r) => r.user_id);
}
