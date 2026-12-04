import "server-only";
import { and, asc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { RemindableOffer } from "@/lib/offers/reminders";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { offers, savedOffers } from "@/server/db/schema";
import { withScope } from "./_base";

/** Saved offers awaiting their reminder (P3-06; the job's reads and its once-only stamp). */
export type SavedKey = { userId: string; offerId: string };
export type SavedReminder = SavedKey & {
  savedAt: Date;
  shopId: string;
  ageRestricted: boolean;
  offer: RemindableOffer;
};

/** A page of unreminded saves of live offers ending before `until`, after the key `after`. */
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
