/**
 * P2-03 Customers page records (PRODUCT §14; security design check 29 Nov 2026, in the P2-03 brief). Migration
 * 0040 adds the RLS, guards and grants. Each row names its member as `(member_user_id, shop_id)` with a composite
 * foreign key onto `memberships (user_id, shop_id)`, so a row can never point at another shop's member (DECISIONS
 * 29 Nov: the key `memberships` already has, not a new index on it).
 */
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { memberships, shops, shopStaff } from "./core";

/** The team's one note per member (reference d16), at most this many characters. */
export const MEMBER_NOTE_MAX = 300;

export const memberNotes = pgTable(
  "member_notes",
  {
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    memberUserId: uuid().notNull(),
    body: text().notNull(),
    /** The team member who last wrote it (RLS: always the caller). */
    updatedBy: uuid().notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.memberUserId] }),
    foreignKey({
      name: "member_notes_membership_fk",
      columns: [t.memberUserId, t.shopId],
      foreignColumns: [memberships.userId, memberships.shopId],
    }).onDelete("cascade"),
    index("member_notes_member_user_id_idx").on(t.memberUserId, t.shopId),
    check("member_notes_body_length", sql`char_length(${t.body}) BETWEEN 1 AND 300`),
  ],
);

/** Who revealed whose phone number, when (append-only; written only by the reveal definer, 0040). */
export const phoneReveals = pgTable(
  "phone_reveals",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    memberUserId: uuid().notNull(),
    revealedBy: uuid().notNull(),
    revealedAt: tz().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "phone_reveals_membership_fk",
      columns: [t.memberUserId, t.shopId],
      foreignColumns: [memberships.userId, memberships.shopId],
    }).onDelete("cascade"),
    index("phone_reveals_shop_revealed_idx").on(t.shopId, t.revealedAt),
    index("phone_reveals_member_user_id_idx").on(t.memberUserId, t.shopId),
  ],
);

export const customerExportStatus = pgEnum("customer_export_status", [
  "pending",
  "ready",
  "failed",
]);

/**
 * An owner's CSV export (job `customers:export`, payload = the id only). The file lives in the private bucket at
 * `exports/<shopId>/<id>.csv` until the 24 h sweep removes it (`file_key` → null, `swept_at`).
 */
export const customerExports = pgTable(
  "customer_exports",
  {
    id: id(),
    shopId: uuid().notNull(),
    requestedBy: uuid().notNull(),
    status: customerExportStatus().notNull().default("pending"),
    requestedAt: tz().notNull().defaultNow(),
    finishedAt: tz(),
    rowCount: integer(),
    fileKey: text(),
    /** A short code (e.g. `requester_not_owner`), never free text or personal data. */
    failure: text(),
    downloadedAt: tz(),
    sweptAt: tz(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "customer_exports_requester_fk",
      columns: [t.shopId, t.requestedBy],
      foreignColumns: [shopStaff.shopId, shopStaff.userId],
    }).onDelete("cascade"),
    uniqueIndex("customer_exports_one_open_uq")
      .on(t.shopId)
      .where(sql`${t.status} = 'pending'`),
    index("customer_exports_shop_requested_idx").on(t.shopId, t.requestedAt),
    index("customer_exports_requested_by_idx").on(t.requestedBy, t.shopId),
    index("customer_exports_sweep_idx")
      .on(t.finishedAt)
      .where(sql`${t.fileKey} IS NOT NULL`),
    check("customer_exports_row_count", sql`${t.rowCount} IS NULL OR ${t.rowCount} >= 0`),
    check(
      "customer_exports_failure_code",
      sql`${t.failure} IS NULL OR ${t.failure} ~ '^[a-z_]{1,40}$'`,
    ),
    check(
      "customer_exports_shape",
      sql`CASE ${t.status}
        WHEN 'pending' THEN ${t.finishedAt} IS NULL AND ${t.fileKey} IS NULL AND ${t.failure} IS NULL
        WHEN 'ready' THEN ${t.finishedAt} IS NOT NULL AND ${t.rowCount} IS NOT NULL AND ${t.failure} IS NULL
          AND (${t.fileKey} IS NULL) = (${t.sweptAt} IS NOT NULL)
        ELSE ${t.finishedAt} IS NOT NULL AND ${t.failure} IS NOT NULL AND ${t.fileKey} IS NULL END`,
    ),
  ],
);

/**
 * "Top 10% by spend (rolling 90 days)" as of the nightly `scheduled:top-spenders` run (DECISIONS 29 Nov: the live
 * ranking over a busy shop's 90 days of approved requests costs 60–150 ms on the 50k seed, over the page budget).
 * One row per shop: the ranked members' ids at `as_of`. Readers (the directory definers, 0041) take it while it is
 * under 26 hours old and drop members who have since left or been erased; a missing or older snapshot falls back to
 * the live ranking. Written only by the worker; moz_app has no access (0041).
 */
export const topSpenderSnapshots = pgTable(
  "top_spender_snapshots",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    asOf: tz().notNull(),
    membershipIds: uuid().array().notNull(),
    ...timestamps(),
  },
  (t) => [
    check(
      "top_spender_snapshots_ids_flat",
      sql`array_ndims(${t.membershipIds}) IS NULL OR array_ndims(${t.membershipIds}) = 1`,
    ),
  ],
);
