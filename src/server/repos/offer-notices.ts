import "server-only";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { OfferNoticeStatus } from "@/lib/announcements";
import type { OfferSegment, StoredOfferAudience } from "@/lib/offers/rules";
import type { ShopReadScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { offerNotices, shopNotices } from "@/server/db/schema";
import { withScope } from "./_base";
import { inSegment, memberAcceptsMarketing } from "./marketing";

/**
 * An offer's notification (P3-04 `notify`, P3-08 step B; migration 0102). Offer managers write through the offers
 * service (RLS: `app_can_manage_offers()`; `offer_notices_guard`, the deferred slot checks); the send job (moz_worker)
 * reads due rows and moves them on, like announcements.
 */

export type OfferNoticeRow = {
  offerId: string;
  shopId: string;
  sendAt: Date;
  status: OfferNoticeStatus;
  recipientCount: number;
  sendCursor: string | null;
  sentAt: Date | null;
};

const ROW = {
  offerId: offerNotices.offerId,
  shopId: offerNotices.shopId,
  sendAt: offerNotices.sendAt,
  status: offerNotices.status,
  recipientCount: offerNotices.recipientCount,
  sendCursor: offerNotices.sendCursor,
  sentAt: offerNotices.sentAt,
};

/** The notice row only: its slot goes in next (`takeNoticeSlot`), both checked at commit. */
export async function insertOfferNotice(
  scope: ShopScope,
  tx: Transaction,
  row: { offerId: string; sendAt: Date },
): Promise<void> {
  await withScope(
    scope,
    (q) => q.insert(offerNotices).values({ ...row, shopId: scope.shopId }),
    tx,
  );
}

/** The shop's notice for this offer (null: none, or not this shop's). */
export async function readOfferNotice(
  scope: ShopReadScope,
  offerId: string,
  tx?: Transaction,
): Promise<OfferNoticeRow | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(ROW)
        .from(offerNotices)
        .where(and(eq(offerNotices.offerId, offerId), eq(offerNotices.shopId, scope.shopId)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * Removes a scheduled notice and frees its slot (the start moved, or the offer ended before it went). False: nothing
 * scheduled to remove. One statement (P3-C close M1): the notice's delete waits on a send job's row lock and, once
 * that job has moved it to sending, matches nothing, so the slot stays with it; the slot's delete runs only for a
 * notice that went (its RLS check reads the statement's snapshot, where the notice is still scheduled).
 */
export async function deleteScheduledOfferNotice(
  scope: ShopScope,
  tx: Transaction,
  offerId: string,
): Promise<boolean> {
  const gone = await withScope(
    scope,
    (q) =>
      q.execute<{ offer_id: string }>(sql`
        WITH gone AS (
          DELETE FROM offer_notices
           WHERE offer_id = ${offerId}::uuid AND status = 'scheduled'
          RETURNING offer_id, shop_id
        ), slot AS (
          DELETE FROM shop_notices n USING gone g
           WHERE n.kind = 'offer' AND n.ref_id = g.offer_id AND n.shop_id = g.shop_id
          RETURNING n.ref_id
        )
        SELECT offer_id FROM gone`),
    tx,
  );
  return gone.length === 1;
}

// ── the send job (moz_worker) ───────────────────────────────────────────────────────────────────────────────

/** Offer notices due by `now` that haven't finished sending, oldest first. */
export async function dueOfferNoticeIds(
  scope: SystemScope,
  now: Date,
  limit: number,
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ offerId: offerNotices.offerId })
      .from(offerNotices)
      .where(
        and(inArray(offerNotices.status, ["scheduled", "sending"]), lte(offerNotices.sendAt, now)),
      )
      .orderBy(asc(offerNotices.sendAt), asc(offerNotices.offerId))
      .limit(limit),
  );
  return rows.map((r) => r.offerId);
}

/** The notice locked for one send step (two workers: the second waits, then sees the first's progress). */
export async function lockOfferNoticeForSend(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
): Promise<OfferNoticeRow | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select(ROW).from(offerNotices).where(eq(offerNotices.offerId, offerId)).for("update"),
    tx,
  );
  return row ?? null;
}

/** The shop a notice belongs to, without a lock (the per-shop send job's ownership check; P3-C close L5). */
export async function offerNoticeShopId(
  scope: SystemScope,
  offerId: string,
): Promise<string | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ shopId: offerNotices.shopId })
      .from(offerNotices)
      .where(eq(offerNotices.offerId, offerId))
      .limit(1),
  );
  return row?.shopId ?? null;
}

export type NoticeOffer = {
  running: boolean;
  adultsOnly: boolean;
  audience: StoredOfferAudience;
  segment: OfferSegment | null;
};

/** The offer at its notice's send: running (live, not ended or removed, started, before its end), 18+, audience. */
export async function readNoticeOffer(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
  shopId: string,
  now: Date,
): Promise<NoticeOffer | null> {
  const at = now.toISOString();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        running: boolean;
        age_restricted: boolean;
        audience: StoredOfferAudience;
        audience_segment: OfferSegment | null;
      }>(sql`
        SELECT age_restricted, audience, audience_segment,
               (status = 'live' AND removed_at IS NULL AND ended_at IS NULL
                AND starts_at <= ${at}::timestamptz AND ends_at > ${at}::timestamptz) AS running
          FROM offers WHERE id = ${offerId}::uuid AND shop_id = ${shopId}::uuid`),
    tx,
  );
  const [r] = [...rows];
  return r
    ? {
        running: r.running,
        adultsOnly: r.age_restricted,
        audience: r.audience,
        segment: r.audience_segment,
      }
    : null;
}

/**
 * The next page (membership id order, after the cursor) of members who accept this shop's "offers" marketing and,
 * for a segment offer, are in its segment now (the Customers page's rules).
 */
export async function offerNoticeRecipientsPage(
  scope: SystemScope,
  tx: Transaction,
  input: {
    shopId: string;
    after: string | null;
    adultsOnly: boolean;
    segment: OfferSegment | null;
    limit: number;
    now: Date;
  },
): Promise<{ membershipId: string; userId: string }[]> {
  const segment = input.segment ? inSegment(input.segment, input.shopId, input.now) : sql`true`;
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string; user_id: string }>(sql`
        SELECT m.id, m.user_id FROM memberships m
         WHERE m.shop_id = ${input.shopId}::uuid
           AND (${input.after}::uuid IS NULL OR m.id > ${input.after}::uuid)
           AND ${memberAcceptsMarketing(input.adultsOnly, "offers")} AND ${segment}
         ORDER BY m.id LIMIT ${input.limit}`),
    tx,
  );
  return [...rows].map((r) => ({ membershipId: r.id, userId: r.user_id }));
}

export async function updateOfferNoticeSend(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
  set: {
    status: OfferNoticeStatus;
    sendCursor?: string | null;
    addRecipients?: number;
    sentAt?: Date;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(offerNotices)
        .set({
          status: set.status,
          ...(set.sendCursor === undefined ? {} : { sendCursor: set.sendCursor }),
          ...(set.addRecipients
            ? { recipientCount: sql`${offerNotices.recipientCount} + ${set.addRecipients}` }
            : {}),
          ...(set.sentAt === undefined ? {} : { sentAt: set.sentAt }),
        })
        .where(eq(offerNotices.offerId, offerId)),
    tx,
  );
}

/** The worker frees a notice's slot once it wasn't sent (`shop_notices_offer_release` allows only that). */
export async function releaseOfferNoticeSlot(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .delete(shopNotices)
        .where(and(eq(shopNotices.kind, "offer"), eq(shopNotices.refId, offerId))),
    tx,
  );
}
