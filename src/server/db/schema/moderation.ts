/**
 * P4-04 moderation (PRODUCT §13, §16; COMPLIANCE §4; plan `docs/phases/P4-04-plan.md` §2, §1.1 D1–D12). The
 * migration (0129) adds what Drizzle can't express: the `moz_moderation` definers that alone write these tables
 * (`moderation_report`, `moderation_decide`, `moderation_appeal`, `moderation_appeal_decide`, the `listings_enqueue`
 * and `private_offer_flags_enqueue` triggers), the append-only guard on `moderation_actions`, the 2-year retention
 * guards, the erasure trigger, and RLS: admin Owner and Moderator read everything here, a customer reads only their
 * own reports, appeals, strikes and suspension; the web role writes nothing directly.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ACTION_REASON_MAX,
  ACTION_REASON_MIN,
  APPEAL_STATUSES,
  APPEAL_TEXT_MAX,
  MODERATION_ACTIONS,
  MODERATION_ITEM_KINDS,
  MODERATION_ITEM_STATUSES,
  MODERATION_SOURCES,
  REPORT_DETAILS_MAX,
  REPORT_REASON_VALUES,
  REPORT_STATUSES,
} from "@/lib/moderation/policy";
import { id, tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";

export const moderationItemKind = pgEnum("moderation_item_kind", MODERATION_ITEM_KINDS);
export const moderationSource = pgEnum("moderation_source", MODERATION_SOURCES);
export const moderationItemStatus = pgEnum("moderation_item_status", MODERATION_ITEM_STATUSES);
export const moderationReportReason = pgEnum("moderation_report_reason", REPORT_REASON_VALUES);
export const moderationReportStatus = pgEnum("moderation_report_status", REPORT_STATUSES);
export const moderationActionKind = pgEnum("moderation_action", MODERATION_ACTIONS);
export const moderationAppealStatus = pgEnum("moderation_appeal_status", APPEAL_STATUSES);

/**
 * One queue entry per target while open (partial unique): holds and reports on the same target attach to it.
 * `target_id` names a listing, a seller's user id, a feedback row or an offer, with no foreign key (the record
 * outlives a listing's 30-day purge). `version` rises when a held listing is edited: a decision names the version
 * it read (stale → `changed`).
 */
export const moderationItems = pgTable(
  "moderation_items",
  {
    id: id(),
    kind: moderationItemKind().notNull(),
    targetId: uuid().notNull(),
    /** The person a strike would land on (the seller); nulled at their erasure. */
    subjectUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    shopId: uuid().references(() => shops.id, { onDelete: "cascade" }),
    source: moderationSource().notNull(),
    matchedTerms: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: moderationItemStatus().notNull().default("open"),
    openedAt: tz().defaultNow().notNull(),
    slaDueAt: tz().notNull(),
    decidedAt: tz(),
    version: integer().notNull().default(1),
  },
  (t) => [
    uniqueIndex("moderation_items_open_target_uq")
      .on(t.kind, t.targetId)
      .where(sql`${t.status} = 'open'`),
    index("moderation_items_status_sla_idx").on(t.status, t.slaDueAt),
    index("moderation_items_subject_idx").on(t.subjectUserId),
    index("moderation_items_decided_idx").on(t.decidedAt),
    check(
      "moderation_items_decided",
      sql`(${t.status} = 'decided') = (${t.decidedAt} IS NOT NULL)`,
    ),
    check("moderation_items_version", sql`${t.version} >= 1`),
  ],
);

/** A report from a customer (listing, seller, offer) or a shop's team (feedback). One per reporter and item. */
export const moderationReports = pgTable(
  "moderation_reports",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => moderationItems.id, { onDelete: "cascade" }),
    /** Nulled at the reporter's erasure (the report stays, D9). */
    reporterId: uuid().references(() => users.id, { onDelete: "set null" }),
    /** The reporting shop for a feedback report. */
    reporterShopId: uuid().references(() => shops.id, { onDelete: "set null" }),
    reason: moderationReportReason().notNull(),
    details: text(),
    status: moderationReportStatus().notNull().default("open"),
    createdAt: tz().defaultNow().notNull(),
    decidedAt: tz(),
  },
  (t) => [
    uniqueIndex("moderation_reports_reporter_item_uq").on(t.reporterId, t.itemId),
    index("moderation_reports_item_idx").on(t.itemId),
    check(
      "moderation_reports_details",
      sql`${t.details} IS NULL OR char_length(${t.details}) BETWEEN 1 AND ${sql.raw(String(REPORT_DETAILS_MAX))}`,
    ),
  ],
);

/** Append-only record of every decision (D2, §7): the web role reads it only through the admin policy. */
export const moderationActions = pgTable(
  "moderation_actions",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => moderationItems.id, { onDelete: "cascade" }),
    actorId: uuid().references(() => users.id, { onDelete: "set null" }),
    action: moderationActionKind().notNull(),
    reason: text(),
    /** An appeal decided by the original moderator because no other active Owner or Moderator existed (D5). */
    soleModerator: boolean().notNull().default(false),
    listingVersion: integer(),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    index("moderation_actions_item_idx").on(t.itemId, t.createdAt),
    index("moderation_actions_actor_idx").on(t.actorId),
    check(
      "moderation_actions_reason",
      sql`(${t.action} NOT IN ('remove', 'warn', 'suspend', 'appeal_deny') OR ${t.reason} IS NOT NULL)
          AND (${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN ${sql.raw(String(ACTION_REASON_MIN))} AND ${sql.raw(String(ACTION_REASON_MAX))})`,
    ),
  ],
);

/** One appeal per action, by its seller, within 30 days (D4, D5). */
export const moderationAppeals = pgTable(
  "moderation_appeals",
  {
    id: id(),
    actionId: uuid()
      .notNull()
      .references(() => moderationActions.id, { onDelete: "cascade" }),
    sellerId: uuid().references(() => users.id, { onDelete: "set null" }),
    text: text().notNull(),
    status: moderationAppealStatus().notNull().default("open"),
    createdAt: tz().defaultNow().notNull(),
    decidedAt: tz(),
  },
  (t) => [
    uniqueIndex("moderation_appeals_action_uq").on(t.actionId),
    index("moderation_appeals_status_idx").on(t.status, t.createdAt),
    index("moderation_appeals_seller_idx").on(t.sellerId),
    check(
      "moderation_appeals_text",
      sql`char_length(${t.text}) BETWEEN 1 AND ${sql.raw(String(APPEAL_TEXT_MAX))}`,
    ),
    check("moderation_appeals_decided", sql`(${t.status} = 'open') = (${t.decidedAt} IS NULL)`),
  ],
);

/** A strike from an upheld remove, warn or suspend (D2). Active while `revoked_at` is null. */
export const sellerStrikes = pgTable(
  "seller_strikes",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actionId: uuid()
      .notNull()
      .references(() => moderationActions.id, { onDelete: "cascade" }),
    createdAt: tz().defaultNow().notNull(),
    revokedAt: tz(),
    revokedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("seller_strikes_action_uq").on(t.actionId),
    index("seller_strikes_user_active_idx")
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/** Row present = suspended from the marketplace (D3); lifting deletes it (the action row is the record). */
export const marketplaceSuspensions = pgTable(
  "marketplace_suspensions",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The suspending action; a manual suspension lifts only when this action's appeal is granted. */
    actionId: uuid()
      .notNull()
      .references(() => moderationActions.id),
    automatic: boolean().notNull(),
    suspendedAt: tz().defaultNow().notNull(),
  },
  (t) => [index("marketplace_suspensions_action_idx").on(t.actionId)],
);

/** A removed listing's text and photo keys as removed (C-212c); no foreign key, so it outlives the 30-day purge. */
export const moderationSnapshots = pgTable(
  "moderation_snapshots",
  {
    listingId: uuid().primaryKey(),
    sellerId: uuid().references(() => users.id, { onDelete: "set null" }),
    title: text().notNull(),
    description: text().notNull(),
    photoKeys: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    reason: text().notNull(),
    removedAt: tz().defaultNow().notNull(),
  },
  (t) => [index("moderation_snapshots_removed_idx").on(t.removedAt)],
);
