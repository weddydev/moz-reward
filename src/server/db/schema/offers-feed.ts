/**
 * P3-05 offers feed (PRODUCT §8, §10; plan `docs/phases/P3-05-plan.md` §2). Migration 0067 adds the RLS, grants and
 * the read definers (`customer_segment_offers`, `offer_banner_variants`).
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";
import { offers } from "./offers";

/**
 * A shop's paid place in the feed's Featured block, `[starts_at, ends_at)`. No web role writes it yet: P3-13 adds the
 * admin writes, the max-3 rule and the payment columns. The feed shows at most 3 whatever the rows say.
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
    ...timestamps(),
  },
  (t) => [
    index("featured_slots_shop_id_idx").on(t.shopId),
    index("featured_slots_ends_at_idx")
      .on(t.endsAt)
      .where(sql`${t.cancelledAt} IS NULL`),
    check("featured_slots_window", sql`${t.endsAt} > ${t.startsAt}`),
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
