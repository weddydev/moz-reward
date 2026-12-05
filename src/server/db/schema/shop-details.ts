/**
 * P1-01 shop details: opening hours, special closures and NFC tags (ARCHITECTURE §4, PRODUCT §3, §14).
 * Open/closed status is computed from these by `src/lib/open-status.ts` (Europe/London).
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  date,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  time,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops, uploads } from "./core";

/** One opening window. `closes <= opens` runs past midnight; `24:00` is the end of the day. */
export const shopHours = pgTable(
  "shop_hours",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** ISO weekday: 1 = Monday … 7 = Sunday. */
    weekday: smallint().notNull(),
    opens: time().notNull(),
    closes: time().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("shop_hours_shop_weekday_opens_uq").on(t.shopId, t.weekday, t.opens),
    check("shop_hours_weekday_iso", sql`${t.weekday} BETWEEN 1 AND 7`),
    check("shop_hours_not_empty", sql`${t.opens} <> ${t.closes}`),
    check("shop_hours_opens_in_day", sql`${t.opens} < '24:00'`),
  ],
);

/** A day the shop is closed whatever its hours say (bank holiday, refit). */
export const shopClosures = pgTable(
  "shop_closures",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    date: date({ mode: "string" }).notNull(),
    note: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("shop_closures_shop_date_uq").on(t.shopId, t.date),
    check("shop_closures_note_length", sql`char_length(${t.note}) <= 120`),
  ],
);

/**
 * P2-05: the shop's gallery (≤ 6 images, ARCHITECTURE §8; positions 0–5 make a seventh impossible). The images job
 * adds a row when a gallery upload is ready; the owner reorders (position) and removes rows in Settings. The
 * (shop, position) uniqueness is a DEFERRABLE constraint (migration 0044) so a reorder can swap positions.
 */
export const shopGallery = pgTable(
  "shop_gallery",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    uploadId: uuid().notNull(),
    position: smallint().notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "shop_gallery_upload_fk",
      columns: [t.uploadId, t.shopId],
      foreignColumns: [uploads.id, uploads.shopId],
    }).onDelete("cascade"),
    uniqueIndex("shop_gallery_upload_uq").on(t.uploadId),
    check("shop_gallery_position", sql`${t.position} BETWEEN 0 AND 5`),
  ],
);

/**
 * P2-14 added `generated` (a batch made it; nobody has it yet) and `shipped` (posted to the shop) before `active`.
 * Committed by drizzle/0063; never used as a literal in DDL of the same migrate run (KNOWN_ISSUES KI-201).
 */
export const nfcTagStatus = pgEnum("nfc_tag_status", [
  "generated",
  "shipped",
  "active",
  "replacement_requested",
  "replacement_sent",
  "replaced",
]);

export const nfcTagBatchStatus = pgEnum("nfc_tag_batch_status", ["generating", "ready"]);

/**
 * P2-14: a batch of tag IDs for one or more shops (`tags_per_shop` each). The `pdf:tag-batch` job writes all its
 * tags in one transaction, then renders the printable sheet to the private bucket (`sheet_key`) and marks it ready.
 */
export const nfcTagBatches = pgTable(
  "nfc_tag_batches",
  {
    id: id(),
    status: nfcTagBatchStatus().notNull().default("generating"),
    shopIds: uuid().array().notNull(),
    tagsPerShop: smallint().notNull(),
    sheetKey: text(),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    readyAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("nfc_tag_batches_created_at_idx").on(t.createdAt),
    index("nfc_tag_batches_created_by_idx").on(t.createdBy),
    check(
      "nfc_tag_batches_size",
      sql`cardinality(${t.shopIds}) BETWEEN 1 AND 100 AND ${t.tagsPerShop} BETWEEN 1 AND 50
          AND cardinality(${t.shopIds}) * ${t.tagsPerShop} <= 500`,
    ),
    check(
      "nfc_tag_batches_ready_iff_sheet",
      sql`(${t.status} = 'ready') = (${t.sheetKey} IS NOT NULL AND ${t.readyAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * A physical NFC tag at the counter. P2-14: each tag has its own unguessable `public_id` (80 random bits) and URL
 * `/t/<public_id>`, which lands on the shop's page with `src=nfc` (`resolve_nfc_tag`, drizzle/0063); tags made
 * before P2-14 carry the shop URL `/s/<code>?src=nfc`. A replaced tag points straight at the shop's current tag
 * (never a chain): enforced by the `nfc_tags_one_hop` constraint trigger (drizzle/0015).
 */
export const nfcTags = pgTable(
  "nfc_tags",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** P2-14: the tag's ID in its URL, 20 lower-case hex characters; the default draws it for rows made in SQL. */
    publicId: text()
      .notNull()
      .default(sql`left(md5(gen_random_uuid()::text), 20)`),
    /** Hardware UID, upper-case hex: 4, 7 or 10 bytes; null for a batch tag nobody has recorded (P2-14). */
    tagUid: text(),
    /** P2-14: the batch that made it (null for tags registered at activation). */
    batchId: uuid().references(() => nfcTagBatches.id, { onDelete: "restrict" }),
    status: nfcTagStatus().notNull().default("active"),
    replacedBy: uuid().references((): AnyPgColumn => nfcTags.id, { onDelete: "restrict" }),
    /**
     * P2-06: the UK date of the last landing that arrived with `src=nfc` while this tag was current (every tag
     * of a shop carries the same URL, so it is the shop's date stamped on its current tags). Written only by
     * `record_nfc_arrival()` (drizzle/0048), at most once per shop per day.
     */
    lastArrivalOn: date({ mode: "string" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("nfc_tags_tag_uid_uq").on(t.tagUid),
    uniqueIndex("nfc_tags_public_id_uq").on(t.publicId),
    index("nfc_tags_shop_id_idx").on(t.shopId),
    index("nfc_tags_batch_id_idx").on(t.batchId),
    check("nfc_tags_public_id_format", sql`${t.publicId} ~ '^[0-9a-f]{20}$'`),
    index("nfc_tags_replaced_by_idx").on(t.replacedBy),
    check(
      "nfc_tags_tag_uid_format",
      sql`${t.tagUid} ~ '^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$'`,
    ),
    check(
      "nfc_tags_replaced_iff_pointer",
      sql`(${t.status} = 'replaced') = (${t.replacedBy} IS NOT NULL)`,
    ),
    check("nfc_tags_not_self", sql`${t.replacedBy} <> ${t.id}`),
  ],
);

/** P2-06: work the platform team picks up. One kind so far; P2-14's QR & NFC page lists and closes them. */
export const adminTaskKind = pgEnum("admin_task_kind", ["nfc_replacement"]);
export const adminTaskStatus = pgEnum("admin_task_status", ["open", "done", "cancelled"]);

/**
 * P2-06 (PRODUCT §14 "request replacement"): an owner's request for a new NFC tag. At most one open task per
 * tag (`admin_tasks_open_tag_uq`): a second request finds the open one. The guard trigger (drizzle/0048) keeps a
 * request on one of its own shop's current tags and lets a request only open, and an admin only close, a task.
 */
export const adminTasks = pgTable(
  "admin_tasks",
  {
    id: id(),
    kind: adminTaskKind().notNull(),
    status: adminTaskStatus().notNull().default("open"),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    nfcTagId: uuid().references(() => nfcTags.id, { onDelete: "cascade" }),
    /** P2-14: the new tag posted for this replacement (set once by "mark sent"; same shop, guard trigger). */
    replacementTagId: uuid().references((): AnyPgColumn => nfcTags.id, { onDelete: "restrict" }),
    requestedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    closedAt: tz(),
    closedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("admin_tasks_open_tag_uq")
      .on(t.nfcTagId)
      .where(sql`${t.status} = 'open' AND ${t.kind} = 'nfc_replacement'`),
    index("admin_tasks_open_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'open'`),
    index("admin_tasks_shop_id_idx").on(t.shopId),
    index("admin_tasks_nfc_tag_id_idx").on(t.nfcTagId),
    index("admin_tasks_replacement_tag_id_idx").on(t.replacementTagId),
    /** P2-C close M1: a spare tag is on its way for one open request at a time. */
    uniqueIndex("admin_tasks_open_replacement_uq")
      .on(t.replacementTagId)
      .where(sql`${t.status} = 'open'`),
    index("admin_tasks_requested_by_idx").on(t.requestedBy),
    index("admin_tasks_closed_by_idx").on(t.closedBy),
    check(
      "admin_tasks_nfc_has_tag",
      sql`${t.kind} <> 'nfc_replacement' OR ${t.nfcTagId} IS NOT NULL`,
    ),
    check("admin_tasks_closed_iff_not_open", sql`(${t.status} = 'open') = (${t.closedAt} IS NULL)`),
  ],
);
