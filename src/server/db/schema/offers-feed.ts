/**
 * P3-05 offers feed (PRODUCT §8, §10; plan `docs/phases/P3-05-plan.md` §2). Migration 0067 adds the RLS, grants and
 * the read definers (`customer_segment_offers`, `offer_banner_variants`).
 */
import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";
import { offers } from "./offers";
import type { PaymentMethod } from "./billing";

/**
 * A shop's paid place in the feed's Featured block, `[starts_at, ends_at)`. Admin owners and finance book, move and
 * cancel slots and record their payment by hand (P3-13, migration 0091). The guard trigger allows at most 3 slots at
 * any instant and never two at once for one shop, under one advisory lock; the feed shows at most 3 whatever the rows
 * say. A slot is never deleted (cancelled instead), so its payment stays on record.
 */
export const featuredSlots = pgTable(
  "featured_slots",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    startsAt: tz().notNull(),
    /** Exclusive. */
    endsAt: tz().notNull(),
    cancelledAt: tz(),
    /** One per booking form (P3-13): a retry or a double submit books once. */
    requestId: uuid().unique("featured_slots_request_id_key"),
    /** The payment, recorded by hand like a plan's (P3-13): all four set together, or none. */
    amountPence: integer(),
    paymentMethod: text().$type<PaymentMethod>(),
    paymentReference: text(),
    paidOn: date({ mode: "string" }),
    paymentRecordedAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("featured_slots_shop_id_idx").on(t.shopId),
    index("featured_slots_starts_at_idx").on(t.startsAt),
    index("featured_slots_ends_at_idx")
      .on(t.endsAt)
      .where(sql`${t.cancelledAt} IS NULL`),
    check("featured_slots_window", sql`${t.endsAt} > ${t.startsAt}`),
    check(
      "featured_slots_payment_all",
      sql`(${t.amountPence} IS NULL) = (${t.paidOn} IS NULL) AND (${t.amountPence} IS NULL) = (${t.paymentMethod} IS NULL) AND (${t.amountPence} IS NULL) = (${t.paymentRecordedAt} IS NULL) AND (${t.paymentReference} IS NULL OR ${t.amountPence} IS NOT NULL)`,
    ),
    check("featured_slots_amount", sql`${t.amountPence} BETWEEN 1 AND 10000000`),
    check(
      "featured_slots_method",
      sql`${t.paymentMethod} IN ('bank_transfer', 'card', 'cash', 'other')`,
    ),
    check(
      "featured_slots_reference_length",
      sql`${t.paymentReference} IS NULL OR char_length(${t.paymentReference}) BETWEEN 1 AND 80`,
    ),
  ],
);

/** A customer's bookmarked offers (customer data: own rows only). P3-06 adds reminders and the saved list. */
export const savedOffers = pgTable(
  "saved_offers",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    offerId: uuid()
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    createdAt: tz().notNull().defaultNow(),
    /** P3-06: stamped once by the reminder job, sent or refused by consent (a re-run sends nothing). */
    remindedAt: tz(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.offerId] }),
    index("saved_offers_offer_id_idx").on(t.offerId),
  ],
);
