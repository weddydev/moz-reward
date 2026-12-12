/**
 * P4-09 Platform broadcasts (PRODUCT §16; plan docs/plans/p4-09.md §3, §10 MUST 5, MUST 7, SHOULD 9, SHOULD 12;
 * migration 0132). An admin owner schedules a short notice to every active shop's team (inbox + push) and a banner
 * on the shop dashboard until `show_until`. Migration 0132 adds the status guard (`broadcasts_status_guard`, by the
 * database clock), RLS, the column grants and the retention guard. Text is plain: the database refuses control and
 * bidi-override characters and `http(s)://` / `www.` (the second wall behind the service's `linkLike`).
 *
 * `broadcast_shops`: which shops a broadcast reached (one row per shop, written by the send job only), the banner's
 * delivery record and the send's idempotency key.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";

export const BROADCAST_STATUSES = ["scheduled", "sending", "sent", "cancelled"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export const BROADCAST_LIMITS = { title: 60, body: 300, showDaysMax: 14 } as const;

/** C0 controls, DEL, LRM/RLM, the embedding/override and isolate characters (body: `\n` allowed). */
const TITLE_BANNED = String.raw`[\x01-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]`;
const BODY_BANNED = String.raw`[\x01-\x09\x0B-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]`;
const LINK = String.raw`(https?://|www\.)`;

export const broadcasts = pgTable(
  "broadcasts",
  {
    id: id(),
    title: text().notNull(),
    body: text().notNull(),
    /** When it goes out (UTC; picked in UK time, or the moment of "Send now"). */
    sendAt: tz().notNull(),
    /** The banner shows until then: 1–14 days after the send. */
    showUntil: tz().notNull(),
    status: text({ enum: BROADCAST_STATUSES }).notNull().default("scheduled"),
    /** The send job's place: the last shop id SQL returned (pages in shop id order). No FK (a reset would resend). */
    sendCursor: uuid(),
    /** Shops reached (`broadcast_shops` rows inserted) and team notifications inserted, page by page. */
    shopsReached: integer().notNull().default(0),
    recipients: integer().notNull().default(0),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    cancelledBy: uuid().references(() => users.id, { onDelete: "set null" }),
    cancelledAt: tz(),
    sentAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("broadcasts_due_idx")
      .on(t.sendAt)
      .where(sql`${t.status} IN ('scheduled', 'sending')`),
    index("broadcasts_show_until_idx").on(t.showUntil),
    index("broadcasts_created_by_idx").on(t.createdBy),
    index("broadcasts_cancelled_by_idx").on(t.cancelledBy),
    check(
      "broadcasts_text",
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(BROADCAST_LIMITS.title))}
          AND char_length(${t.body}) BETWEEN 1 AND ${sql.raw(String(BROADCAST_LIMITS.body))}
          AND char_length(btrim(${t.title})) > 0 AND char_length(btrim(${t.body})) > 0`,
    ),
    check(
      "broadcasts_plain_text",
      sql`${t.title} !~ ${sql.raw(`'${TITLE_BANNED}'`)} AND ${t.body} !~ ${sql.raw(`'${BODY_BANNED}'`)}
          AND ${t.title} !~* ${sql.raw(`'${LINK}'`)} AND ${t.body} !~* ${sql.raw(`'${LINK}'`)}`,
    ),
    check(
      "broadcasts_window",
      sql`${t.sendAt} < ${t.showUntil}
          AND ${t.showUntil} <= ${t.sendAt} + interval '${sql.raw(String(BROADCAST_LIMITS.showDaysMax))} days'`,
    ),
    check(
      "broadcasts_status_shape",
      sql`${t.status} IN ('scheduled', 'sending', 'sent', 'cancelled')
          AND (${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)
          AND (${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)
          AND ${t.shopsReached} >= 0 AND ${t.recipients} >= 0`,
    ),
  ],
);

export const broadcastShops = pgTable(
  "broadcast_shops",
  {
    broadcastId: uuid()
      .notNull()
      .references(() => broadcasts.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    deliveredAt: tz().defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.broadcastId, t.shopId] }),
    index("broadcast_shops_shop_idx").on(t.shopId, t.deliveredAt.desc()),
  ],
);
