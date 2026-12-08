/**
 * P3-08 Announcements (PRODUCT §9, §14 "Announcements"; rules `src/lib/announcements.ts`). Migration 0101 adds the
 * guards, RLS and column grants. The owner composes, schedules and cancels through the service; the send job
 * (moz_worker) moves a row to sending, sent or not_sent and counts its recipients. No customer data lives here.
 *
 * `shop_notices` is the one ledger the shop's cap counts (2 per rolling 7 days): one row per announcement, offer
 * notification and happy-hour start notice, at the time it goes out (a scheduled one holds its slot from scheduling).
 * Every writer takes the shop's notice lock first (`lockShopNotices`).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ANNOUNCEMENT_LIMITS as L,
  ANNOUNCEMENT_STATUSES,
  OFFER_NOTICE_STATUSES,
  SHOP_NOTICE_KINDS,
} from "@/lib/announcements";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";
import { offers } from "./offers";

const n = (v: number): string => String(v);

export const announcements = pgTable(
  "announcements",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    title: text().notNull(),
    body: text().notNull(),
    /** One of this shop's live offers when composed; sent without the link if it has ended by the send. */
    offerId: uuid().references(() => offers.id, { onDelete: "set null" }),
    /**
     * Only members who confirmed they're 18 or over get it (P3-C close S2, COMPLIANCE §7): the owner's choice, and
     * always on when the linked offer is 18+. Fixed once written.
     */
    adultsOnly: boolean().notNull().default(false),
    /** When it goes out (UTC; picked in UK time, or the moment of "Send now"). */
    sendAt: tz().notNull(),
    status: text({ enum: ANNOUNCEMENT_STATUSES }).notNull().default("scheduled"),
    /** Members who received it (inbox rows written), counted page by page as it sends. */
    recipientCount: integer().notNull().default(0),
    /**
     * The send job's place: the last membership id it has handled (pages in membership id order). No foreign key: a
     * deleted membership must not reset it (a reset would send again).
     */
    sendCursor: uuid(),
    sentAt: tz(),
    cancelledAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("announcements_shop_send_idx").on(t.shopId, t.sendAt),
    index("announcements_due_idx")
      .on(t.sendAt)
      .where(sql`${t.status} IN ('scheduled', 'sending')`),
    index("announcements_offer_idx").on(t.offerId),
    index("announcements_created_by_idx").on(t.createdBy),
    check(
      "announcements_text",
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(n(L.title))}
          AND char_length(${t.body}) BETWEEN 1 AND ${sql.raw(n(L.body))}`,
    ),
    check(
      "announcements_status_shape",
      sql`${t.status} IN ('scheduled', 'sending', 'sent', 'cancelled', 'not_sent')
          AND (${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)
          AND (${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)
          AND ${t.recipientCount} >= 0`,
    ),
  ],
);

export const shopNotices = pgTable(
  "shop_notices",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    kind: text({ enum: SHOP_NOTICE_KINDS }).notNull(),
    /** The announcement, offer or happy-hour window the notice is for. */
    refId: uuid().notNull(),
    /** The moment it counts at: when it goes out (a scheduled announcement's send time). */
    countsAt: tz().notNull(),
    /**
     * P3-14 (0118): the team member whose request took the slot, set by the database from the session's own user
     * (`shop_notices_used_by`), never by the app; NULL for the worker (a happy-hour notice), rows before 0118 and a
     * deleted user. The owner's quota line names it.
     */
    usedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("shop_notices_ref_uq").on(t.kind, t.refId),
    index("shop_notices_shop_idx").on(t.shopId, t.countsAt),
    index("shop_notices_used_by_idx").on(t.usedBy),
    check("shop_notices_kind", sql`${t.kind} IN ('announcement', 'offer', 'happy_hour')`),
  ],
);

/**
 * An offer's notification (P3-04 `notify`, P3-08 step B; migration 0102): one per offer, created at publish together
 * with its `shop_notices` slot (counts at the offer's start). The minute sweep (or the publish's own job, when it
 * starts at once) sends it in pages behind `send_cursor`, like an announcement. No customer data.
 */
export const offerNotices = pgTable(
  "offer_notices",
  {
    offerId: uuid()
      .primaryKey()
      .references(() => offers.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** The offer's start when it was published (or its moved start): the slot's `counts_at`. */
    sendAt: tz().notNull(),
    status: text({ enum: OFFER_NOTICE_STATUSES }).notNull().default("scheduled"),
    recipientCount: integer().notNull().default(0),
    /** As `announcements.send_cursor`: no foreign key, so a deleted membership can't reset it. */
    sendCursor: uuid(),
    sentAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("offer_notices_shop_idx").on(t.shopId),
    index("offer_notices_due_idx")
      .on(t.sendAt)
      .where(sql`${t.status} IN ('scheduled', 'sending')`),
    check(
      "offer_notices_status_shape",
      sql`${t.status} IN ('scheduled', 'sending', 'sent', 'not_sent')
          AND (${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)
          AND ${t.recipientCount} >= 0`,
    ),
  ],
);
