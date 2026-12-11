/**
 * P4-08 fraud monitor bookkeeping (plan docs/plans/p4-08.md §2–3; `fraudFlags` itself stays in `ledger.ts`).
 * Migration `p4_08_fraud` adds the walls this file can't express: RLS (worker only; nobody else reads or writes),
 * the device-signal definers (writes through `device_signal_record*`, reads as counts only), the retention guard, the
 * erasure trigger and the insert cap.
 *
 * - `fraud_award_events`: the award-check job's replay marker, one row per receipt (counters move only once).
 * - `fraud_shop_award_days`, `fraud_customer_days`, `fraud_staff_customer_weeks`: the incremental aggregates the
 *   award rules read (never a scan of the ledger).
 * - `fraud_cursors`: where the device sweep stopped (not personal data).
 * - `device_signals` (C-102): hashed device signals that survive sign-out, kept 90 days, fraud and security only.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  DEVICE_BROWSER_MAX,
  DEVICE_HASH_BYTES,
  DEVICE_SIGNAL_SCOPES,
  DEVICE_SIGNAL_SOURCES,
} from "@/lib/fraud/device";
import { id, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";
import { receipts } from "./ledger";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** The award-check job's replay marker: present → this award's counters already moved. */
export const fraudAwardEvents = pgTable("fraud_award_events", {
  receiptId: uuid()
    .primaryKey()
    .references(() => receipts.id, { onDelete: "cascade" }),
  processedAt: tz().notNull().defaultNow(),
});

/** Rule 1: approved awards and their gold per shop per UK day (the 30-day baseline reads ≤ 31 rows by PK). */
export const fraudShopAwardDays = pgTable(
  "fraud_shop_award_days",
  {
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    ukDay: date({ mode: "string" }).notNull(),
    n: integer().notNull().default(0),
    sumGold: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.ukDay] }),
    index("fraud_shop_award_days_day_idx").on(t.ukDay),
    check("fraud_shop_award_days_counts", sql`${t.n} >= 0 AND ${t.sumGold} >= 0`),
  ],
);

/** Rule 2: awards to one customer per UK day, across all shops. */
export const fraudCustomerDays = pgTable(
  "fraud_customer_days",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ukDay: date({ mode: "string" }).notNull(),
    n: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.ukDay] }),
    index("fraud_customer_days_day_idx").on(t.ukDay),
    check("fraud_customer_days_counts", sql`${t.n} >= 0`),
  ],
);

/** Rule 3: awards by one team member to one customer at one shop per ISO week (London Monday). */
export const fraudStaffCustomerWeeks = pgTable(
  "fraud_staff_customer_weeks",
  {
    staffUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    customerUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    weekStart: date({ mode: "string" }).notNull(),
    n: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.staffUserId, t.customerUserId, t.shopId, t.weekStart] }),
    index("fraud_staff_customer_weeks_customer_idx").on(t.customerUserId),
    index("fraud_staff_customer_weeks_shop_idx").on(t.shopId),
    index("fraud_staff_customer_weeks_week_idx").on(t.weekStart),
    check("fraud_staff_customer_weeks_counts", sql`${t.n} >= 0`),
  ],
);

/** Where each fraud sweep stopped (keyset); one row per sweep (`fraud-device`). No personal data. */
export const fraudCursors = pgTable("fraud_cursors", {
  name: text().primaryKey(),
  cursorCreatedAt: tz(),
  cursorId: uuid(),
  updatedAt: tz().notNull().defaultNow(),
});

export const deviceSignalScope = pgEnum("device_signal_scope", DEVICE_SIGNAL_SCOPES);
export const deviceSignalSource = pgEnum("device_signal_source", DEVICE_SIGNAL_SOURCES);

/**
 * C-102 device signals: who was seen on which (browser family, hashed IP[, header fingerprint hash]) and where it was
 * captured. No raw IP or user agent; `fpHash` NULL while the fingerprint switch is off (H1), `ipHash` NULL when the
 * client IP is unknown (M4: never matches). One row per user, key, scope and source; `lastSeenAt` moves on repeats.
 */
export const deviceSignals = pgTable(
  "device_signals",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fpHash: bytea(),
    ipHash: bytea(),
    browser: text().notNull(),
    scopeKind: deviceSignalScope().notNull(),
    source: deviceSignalSource().notNull(),
    firstSeenAt: tz().notNull().defaultNow(),
    lastSeenAt: tz().notNull().defaultNow(),
  },
  (t) => [
    unique("device_signals_key_uq")
      .on(t.userId, t.browser, t.fpHash, t.ipHash, t.scopeKind, t.source)
      .nullsNotDistinct(),
    index("device_signals_browser_ip_idx").on(t.browser, t.ipHash, t.lastSeenAt),
    index("device_signals_fp_ip_idx")
      .on(t.fpHash, t.ipHash, t.lastSeenAt)
      .where(sql`${t.fpHash} IS NOT NULL`),
    index("device_signals_user_first_idx").on(t.userId, t.firstSeenAt),
    // The device sweep's keyset (rule 6) and the 90-day purge.
    index("device_signals_first_idx").on(t.firstSeenAt, t.id),
    index("device_signals_last_idx").on(t.lastSeenAt),
    check(
      "device_signals_shape",
      sql`(${t.fpHash} IS NULL OR octet_length(${t.fpHash}) = ${sql.raw(String(DEVICE_HASH_BYTES))})
          AND (${t.ipHash} IS NULL OR octet_length(${t.ipHash}) = ${sql.raw(String(DEVICE_HASH_BYTES))})
          AND char_length(${t.browser}) BETWEEN 1 AND ${sql.raw(String(DEVICE_BROWSER_MAX))}
          AND ${t.lastSeenAt} >= ${t.firstSeenAt}`,
    ),
  ],
);
