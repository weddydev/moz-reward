/**
 * P3-07 Web Push and notification preferences (PRODUCT §9, COMPLIANCE §3; security design
 * `docs/plans/P3-07-security-design.md`). Migration 0099 adds RLS, column grants, the guards, the move definer
 * (`push_subscription_move`, owner `moz_push`), the category-consent triggers, erasure and the retention guard.
 *
 * - `push_subscriptions`: one browser's subscription. The endpoint is personal data that works like a bearer token
 *   (MUST 5): never logged, never in a job payload (jobs carry ids), never exported (only its host). Tied to the
 *   session that made it (MUST 7): signing out, a revoked or deleted session removes it by the foreign key.
 * - `push_deliveries`: one push of one notification to one subscription, committed before the send (MUST 10); each
 *   attempt claims it with a short lease (`claimed_until`, 0100).
 * - `marketing_push_ledger`: the cross-shop cap's count, one row per (user, notification), however many devices.
 * - `notification_preferences`: the customer's global marketing categories (all on until turned off).
 * - `notification_category_consents`: every category change, append-only, like `marketing_consents` (MUST 15).
 *
 * `notification_id` has no foreign key: `notifications` is partitioned with a composite key (0027) and its rows are
 * dropped by whole partitions; delivery and ledger rows are purged long before (30 days).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { MARKETING_CATEGORIES } from "@/lib/notification-preferences";
import { id, timestamps, tz } from "./_columns";
import { sessions, users } from "./auth";
import { shops } from "./core";

export const PUSH_DELIVERY_STATUSES = ["pending", "sent", "failed", "gone", "dropped"] as const;
export type PushDeliveryStatus = (typeof PUSH_DELIVERY_STATUSES)[number];

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    createdAt: tz().defaultNow().notNull(),
    lastUsedAt: tz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint),
    index("push_subscriptions_user_created_idx").on(t.userId, t.createdAt),
    index("push_subscriptions_session_idx").on(t.sessionId),
    index("push_subscriptions_last_used_idx").on(t.lastUsedAt),
    check(
      "push_subscriptions_shape",
      sql`char_length(${t.endpoint}) BETWEEN 1 AND 1024 AND ${t.endpoint} LIKE 'https://%'
          AND ${t.p256dh} ~ '^[A-Za-z0-9_-]{87}$' AND ${t.auth} ~ '^[A-Za-z0-9_-]{22}$'`,
    ),
  ],
);

export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: id(),
    notificationId: uuid().notNull(),
    subscriptionId: uuid()
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text({ enum: PUSH_DELIVERY_STATUSES }).notNull().default("pending"),
    attempts: smallint().notNull().default(0),
    createdAt: tz().defaultNow().notNull(),
    sentAt: tz(),
    /**
     * P3-07 step B (0100): while a send of this delivery is in flight (a short lease), so a second job for the same
     * notification can't send it at the same time; cleared when the attempt settles.
     */
    claimedUntil: tz(),
  },
  (t) => [
    uniqueIndex("push_deliveries_notification_subscription_uq").on(
      t.notificationId,
      t.subscriptionId,
    ),
    index("push_deliveries_subscription_idx").on(t.subscriptionId),
    index("push_deliveries_user_idx").on(t.userId),
    index("push_deliveries_created_idx").on(t.createdAt),
    check(
      "push_deliveries_status",
      sql`${t.status} IN ('pending', 'sent', 'failed', 'gone', 'dropped') AND ${t.attempts} BETWEEN 0 AND 5
          AND (${t.sentAt} IS NULL OR ${t.status} = 'sent')`,
    ),
    check("push_deliveries_claim", sql`${t.claimedUntil} IS NULL OR ${t.status} = 'pending'`),
  ],
);

export const marketingPushLedger = pgTable(
  "marketing_push_ledger",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationId: uuid().notNull(),
    shopId: uuid().references(() => shops.id, { onDelete: "set null" }),
    sentAt: tz().defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.notificationId] }),
    index("marketing_push_ledger_user_sent_idx").on(t.userId, t.sentAt),
    index("marketing_push_ledger_sent_idx").on(t.sentAt),
  ],
);

export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  offers: boolean().notNull().default(true),
  rewards: boolean().notNull().default(true),
  reminders: boolean().notNull().default(true),
  ...timestamps(),
});

export const notificationCategoryConsents = pgTable(
  "notification_category_consents",
  {
    id: id(),
    /** No foreign key, like `marketing_consents`: the record outlives the account it describes (pseudonymous). */
    userId: uuid().notNull(),
    category: text({ enum: MARKETING_CATEGORIES }).notNull(),
    enabled: boolean().notNull(),
    wordingVersion: text().notNull(),
    /** SHA-256 (hex) of the exact text the server rendered (`categoryConsentText`). */
    wordingHash: text().notNull(),
    actorId: uuid(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    index("notification_category_consents_user_idx").on(t.userId, t.category, t.createdAt),
    check(
      "notification_category_consents_category",
      sql`${t.category} IN ('offers', 'rewards', 'reminders')`,
    ),
    check(
      "notification_category_consents_wording",
      sql`${t.wordingHash} ~ '^[0-9a-f]{64}$' AND char_length(${t.wordingVersion}) BETWEEN 1 AND 32`,
    ),
  ],
);
