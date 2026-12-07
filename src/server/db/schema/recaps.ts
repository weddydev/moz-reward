/**
 * P3-12 monthly recap (PRODUCT §10; rules `src/lib/recap.ts`; plan `docs/plans/P3-12.md`). One row per customer and
 * UK calendar month, written once by `scheduled:monthly-recap` (moz_worker) and never changed. Migration 0109 adds the
 * owner-only RLS (the customer reads their own), the erasure trigger and the retention guard. The favourite shop's
 * name is a snapshot: a shop closed (or removed) later is still named.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, tz } from "./_columns";
import { customerProfiles, shops } from "./core";

export const monthlyRecaps = pgTable(
  "monthly_recaps",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => customerProfiles.userId, { onDelete: "cascade" }),
    /** The UK calendar month, `YYYY-MM`. */
    month: text().notNull(),
    visits: integer().notNull(),
    gold: integer().notNull(),
    ingots: integer().notNull(),
    favouriteShopId: uuid().references(() => shops.id, { onDelete: "set null" }),
    favouriteShopName: text().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("monthly_recaps_user_month_uq").on(t.userId, t.month),
    index("monthly_recaps_created_idx").on(t.createdAt),
    index("monthly_recaps_favourite_shop_idx").on(t.favouriteShopId),
    check("monthly_recaps_month", sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("monthly_recaps_counts", sql`${t.visits} >= 1 AND ${t.gold} >= 0 AND ${t.ingots} >= 0`),
    check("monthly_recaps_shop_name", sql`char_length(${t.favouriteShopName}) BETWEEN 1 AND 120`),
  ],
);
