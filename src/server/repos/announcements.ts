import "server-only";
import { and, asc, desc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import {
  type AnnouncementStatus,
  SHOP_NOTICE_WINDOW_MS,
  type ShopNoticeKind,
} from "@/lib/announcements";
import { newId } from "@/lib/id";
import type { ShopReadScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { announcements, shopNotices } from "@/server/db/schema";
import { inShop, withScope } from "./_base";
import { memberAcceptsMarketing } from "./marketing";

/**
 * Announcements and the shop's notice ledger (P3-08; migration 0101). The owner writes through the service (RLS:
 * owner only; `announcements_guard`, `shop_notices_cap`); the send job (moz_worker) reads due rows and moves them on.
 */

export type AnnouncementRow = {
  id: string;
  shopId: string;
  title: string;
  body: string;
  offerId: string | null;
  adultsOnly: boolean;
  sendAt: Date;
  status: AnnouncementStatus;
  recipientCount: number;
  sendCursor: string | null;
  sentAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
};

const ROW = {
  id: announcements.id,
  shopId: announcements.shopId,
  title: announcements.title,
  body: announcements.body,
  offerId: announcements.offerId,
  adultsOnly: announcements.adultsOnly,
  sendAt: announcements.sendAt,
  status: announcements.status,
  recipientCount: announcements.recipientCount,
  sendCursor: announcements.sendCursor,
  sentAt: announcements.sentAt,
  cancelledAt: announcements.cancelledAt,
  createdAt: announcements.createdAt,
};

/**
 * One notice writer at a time per shop (announcements, offer notifications, happy-hour notices): the cap is read and
 * the new notice written under it. `shop_notices_cap` takes the same lock, so a writer that skips this still waits.
 */
export async function lockShopNotices(
  scope: ShopScope | SystemScope,
  tx: Transaction,
  shopId: string,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`shop_notices:${shopId}`}, 0))`,
      ),
    tx,
  );
}

/** The times of the shop's notices that can share a 7-day window with any moment from `from` to `to`. */
export async function shopNoticeTimes(
  scope: ShopReadScope | SystemScope,
  shopId: string,
  span: { from: Date; to: Date },
  tx?: Transaction,
): Promise<Date[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ countsAt: shopNotices.countsAt })
        .from(shopNotices)
        .where(
          and(
            eq(shopNotices.shopId, shopId),
            gt(shopNotices.countsAt, new Date(span.from.getTime() - SHOP_NOTICE_WINDOW_MS)),
            lt(shopNotices.countsAt, new Date(span.to.getTime() + SHOP_NOTICE_WINDOW_MS)),
          ),
        )
        .orderBy(asc(shopNotices.countsAt)),
    tx,
  );
  return rows.map((r) => r.countsAt);
}

/** The slots counting toward the cap around `at` (P3-14: who used them; the same rows as `shopNoticeTimes`). */
export async function shopNoticeSlots(
  scope: ShopReadScope,
  shopId: string,
  at: Date,
): Promise<{ countsAt: Date; kind: ShopNoticeKind; usedBy: string | null }[]> {
  return withScope(scope, (q) =>
    q
      .select({
        countsAt: shopNotices.countsAt,
        kind: shopNotices.kind,
        usedBy: shopNotices.usedBy,
      })
      .from(shopNotices)
      .where(
        and(
          eq(shopNotices.shopId, shopId),
          gt(shopNotices.countsAt, new Date(at.getTime() - SHOP_NOTICE_WINDOW_MS)),
          lt(shopNotices.countsAt, new Date(at.getTime() + SHOP_NOTICE_WINDOW_MS)),
        ),
      )
      .orderBy(asc(shopNotices.countsAt)),
  );
}

export async function insertShopNotice(
  scope: ShopScope | SystemScope,
  tx: Transaction,
  row: { shopId: string; kind: ShopNoticeKind; refId: string; countsAt: Date },
): Promise<void> {
  await withScope(scope, (q) => q.insert(shopNotices).values({ id: newId(), ...row }), tx);
}

/** Frees an announcement's slot (owner: once it is cancelled, RLS; worker: once it is not sent). */
export async function deleteAnnouncementNotice(
  scope: ShopScope | SystemScope,
  tx: Transaction,
  announcementId: string,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .delete(shopNotices)
        .where(and(eq(shopNotices.kind, "announcement"), eq(shopNotices.refId, announcementId))),
    tx,
  );
}

export async function insertAnnouncement(
  scope: ShopScope,
  tx: Transaction,
  row: {
    id: string;
    title: string;
    body: string;
    offerId: string | null;
    adultsOnly: boolean;
    sendAt: Date;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.insert(announcements).values({ ...row, shopId: scope.shopId, createdBy: scope.userId }),
    tx,
  );
}

/** The shop's announcement, locked for this transaction (null: not this shop's, or none). */
export async function lockShopAnnouncement(
  scope: ShopScope,
  tx: Transaction,
  id: string,
): Promise<AnnouncementRow | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(ROW)
        .from(announcements)
        .where(inShop(announcements.shopId, scope, eq(announcements.id, id)))
        .for("update"),
    tx,
  );
  return row ?? null;
}

export async function cancelAnnouncementRow(
  scope: ShopScope,
  tx: Transaction,
  id: string,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(announcements)
        .set({ status: "cancelled", cancelledAt: sql`now()` })
        .where(
          inShop(
            announcements.shopId,
            scope,
            eq(announcements.id, id),
            eq(announcements.status, "scheduled"),
          ),
        )
        .returning({ id: announcements.id }),
    tx,
  );
  return rows.length === 1;
}

/** The shop's announcements, latest send time first (history: scheduled, sending, sent, cancelled, not sent). */
export async function listShopAnnouncements(
  scope: ShopReadScope,
  limit: number,
): Promise<AnnouncementRow[]> {
  return withScope(scope, (q) =>
    q
      .select(ROW)
      .from(announcements)
      .where(inShop(announcements.shopId, scope))
      .orderBy(desc(announcements.sendAt), desc(announcements.id))
      .limit(limit),
  );
}

// ── the send job (moz_worker) ───────────────────────────────────────────────────────────────────────────────

/** Announcements due by `now` that haven't finished sending, oldest first. */
export async function dueAnnouncementIds(
  scope: SystemScope,
  now: Date,
  limit: number,
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: announcements.id })
      .from(announcements)
      .where(
        and(
          inArray(announcements.status, ["scheduled", "sending"]),
          lte(announcements.sendAt, now),
        ),
      )
      .orderBy(asc(announcements.sendAt), asc(announcements.id))
      .limit(limit),
  );
  return rows.map((r) => r.id);
}

/** Whether the announcement belongs to the shop (a "Send now" job acts on its producer's shop only). */
export async function announcementOfShop(
  scope: SystemScope,
  id: string,
  shopId: string,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: announcements.id })
      .from(announcements)
      .where(and(eq(announcements.id, id), eq(announcements.shopId, shopId)))
      .limit(1),
  );
  return rows.length === 1;
}

/** The announcement locked for one send step (two workers: the second waits, then sees the first's progress). */
export async function lockAnnouncementForSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
): Promise<AnnouncementRow | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select(ROW).from(announcements).where(eq(announcements.id, id)).for("update"),
    tx,
  );
  return row ?? null;
}

export type LinkedOffer = { live: boolean; adultsOnly: boolean };

/** The linked offer at the send: still live (published, not ended or removed, started, before its end) and 18+. */
export async function readLinkedOffer(
  scope: SystemScope,
  tx: Transaction,
  offerId: string,
  shopId: string,
  now: Date,
): Promise<LinkedOffer | null> {
  const at = now.toISOString();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ live: boolean; age_restricted: boolean }>(sql`
        SELECT age_restricted,
               (status = 'live' AND removed_at IS NULL AND ended_at IS NULL
                AND (starts_at IS NULL OR starts_at <= ${at}::timestamptz)
                AND (ends_at IS NULL OR ends_at > ${at}::timestamptz)) AS live
          FROM offers WHERE id = ${offerId}::uuid AND shop_id = ${shopId}::uuid`),
    tx,
  );
  const [r] = [...rows];
  return r ? { live: r.live, adultsOnly: r.age_restricted } : null;
}

/** The next page (membership id order, after the cursor) of members who accept this shop's "offers" marketing. */
export async function announcementRecipientsPage(
  scope: SystemScope,
  tx: Transaction,
  input: { shopId: string; after: string | null; adultsOnly: boolean; limit: number },
): Promise<{ membershipId: string; userId: string }[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string; user_id: string }>(sql`
        SELECT m.id, m.user_id FROM memberships m
         WHERE m.shop_id = ${input.shopId}::uuid
           AND (${input.after}::uuid IS NULL OR m.id > ${input.after}::uuid)
           AND ${memberAcceptsMarketing(input.adultsOnly, "offers")}
         ORDER BY m.id LIMIT ${input.limit}`),
    tx,
  );
  return [...rows].map((r) => ({ membershipId: r.id, userId: r.user_id }));
}

export async function updateAnnouncementSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
  set: {
    status: AnnouncementStatus;
    sendCursor?: string | null;
    addRecipients?: number;
    sentAt?: Date | null;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(announcements)
        .set({
          status: set.status,
          ...(set.sendCursor === undefined ? {} : { sendCursor: set.sendCursor }),
          ...(set.addRecipients
            ? { recipientCount: sql`${announcements.recipientCount} + ${set.addRecipients}` }
            : {}),
          ...(set.sentAt === undefined ? {} : { sentAt: set.sentAt }),
        })
        .where(eq(announcements.id, id)),
    tx,
  );
}
