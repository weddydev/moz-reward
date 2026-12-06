/**
 * P3-09 happy-hour start notices (PRODUCT §10 "Optional push at start"; rules `src/lib/loyalty/happy-hour.ts`).
 * Migration 0106 adds the guard, the slot rules and RLS. Only the worker writes: the minute sweep creates one row
 * per shop and window start (unique, so a window is noticed once), either `sending` with its `shop_notices` slot
 * (kind `happy_hour`, counting at `send_at`) or `skipped` (cap full or plan wall, no slot), then sends it in pages
 * behind `send_cursor` like an offer notice. No customer data.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { shops } from "./core";

export const HAPPY_HOUR_NOTICE_STATUSES = ["sending", "sent", "skipped"] as const;
export const HAPPY_HOUR_SKIP_REASONS = ["cap", "plan"] as const;

export const happyHourNotices = pgTable(
  "happy_hour_notices",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** The window's span on its day (`windowSpan`): the notice is about this run of the window. */
    startsAt: tz().notNull(),
    endsAt: tz().notNull(),
    percent: smallint().notNull(),
    /** When the sweep took it (the slot's `counts_at`); at or after `starts_at`, before `ends_at`. */
    sendAt: tz().notNull(),
    status: text({ enum: HAPPY_HOUR_NOTICE_STATUSES }).notNull(),
    skipReason: text({ enum: HAPPY_HOUR_SKIP_REASONS }),
    recipientCount: integer().notNull().default(0),
    /** As `offer_notices.send_cursor`: no foreign key, so a deleted membership can't reset it. */
    sendCursor: uuid(),
    sentAt: tz(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("happy_hour_notices_window_uq").on(t.shopId, t.startsAt),
    index("happy_hour_notices_due_idx")
      .on(t.sendAt)
      .where(sql`${t.status} = 'sending'`),
    check(
      "happy_hour_notices_shape",
      sql`${t.status} IN ('sending', 'sent', 'skipped')
          AND (${t.status} = 'skipped') = (${t.skipReason} IS NOT NULL)
          AND (${t.skipReason} IS NULL OR ${t.skipReason} IN ('cap', 'plan'))
          AND (${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)
          AND ${t.percent} IN (150, 200, 300)
          AND ${t.endsAt} > ${t.startsAt}
          AND ${t.sendAt} >= ${t.startsAt} AND ${t.sendAt} < ${t.endsAt}
          AND ${t.recipientCount} >= 0`,
    ),
  ],
);
