/**
 * P1-12 loyalty records (PRODUCT §5, §6, §11; ARCHITECTURE §4; ENGINEERING §6–7). Migration 0029 adds the
 * guards, grants and RLS that make these walls (append-only ledger, self-award ban, staff limit, reversal
 * authority, gapless receipt numbers) hold in the database, not only in the approval service.
 *
 * Erasure and resets: `ledger_entries` has no foreign keys (append-only rows survive a user's erasure,
 * pseudonymous: the membership id only). `rewards` and `receipts` name the membership without a foreign key
 * too (business records kept pseudonymous after erasure, DECISIONS 26 Nov), and cascade only from their shop
 * (shops are never hard-deleted in production; the demo reset and tests do, and the counter goes with them).
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CountryCode } from "@/lib/countries";
import { FRAUD_CONTACT_MESSAGE_MAX, FRAUD_RESOLUTIONS } from "@/lib/fraud/flags";
import { FRAUD_SEVERITIES } from "@/lib/fraud/severity";
import { id, tz } from "./_columns";
import { users } from "./auth";
import { memberships, shops, uploads } from "./core";
import { offerClaims } from "./offer-claims";

export const LEDGER_TYPES = [
  "earn",
  "bonus_streak",
  "bonus_referral",
  "bonus_game",
  "redeem",
  "reversal",
  "expiry",
  "adjustment",
] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];
export const ledgerType = pgEnum("ledger_type", LEDGER_TYPES);

/** Preset reasons for a reversal (PRODUCT §5); stored in the ledger's `ref` as a code, never free text. */
export const REVERSAL_REASONS = ["refund", "mistake", "wrong_customer", "other"] as const;
export type ReversalReason = (typeof REVERSAL_REASONS)[number];

/** Hard bound on one ledger row's gold (the platform cap is far below; this only stops absurd values). */
export const LEDGER_POINTS_BOUND = 100_000;

/**
 * Append-only gold movements (UPDATE/DELETE/TRUNCATE blocked by trigger for every role). `points` is the signed
 * change: earn and bonuses > 0, reversal and expiry < 0, redeem 0. `ref` holds ids, numbers and codes only
 * (CHECK on its keys), never names, emails, phones or free text.
 */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: id(),
    membershipId: uuid().notNull(),
    /** Copied for RLS and the shop's queries (no FK: rows outlive their shop's demo reset). */
    shopId: uuid().notNull(),
    type: ledgerType().notNull(),
    points: integer().notNull(),
    programVersion: integer(),
    requestId: uuid(),
    receiptId: uuid(),
    /** One row per movement: `<requestId>:earn`, `<requestId>:bonus_streak`, `<receiptId>:reversal`. */
    idempotencyKey: text().notNull(),
    ref: jsonb().$type<Record<string, string | number | boolean>>().notNull().default({}),
    createdBy: uuid(),
    /** The writing transaction (database-stamped): the memberships and rewards guards check it. */
    txId: bigint({ mode: "bigint" })
      .notNull()
      .default(sql`txid_current()`),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ledger_entries_idempotency_key_uq").on(t.idempotencyKey),
    uniqueIndex("ledger_entries_one_reversal_uq")
      .on(t.receiptId)
      .where(sql`${t.type} = 'reversal'`),
    index("ledger_entries_membership_created_idx").on(t.membershipId, t.createdAt),
    index("ledger_entries_membership_tx_idx").on(t.membershipId, t.txId),
    index("ledger_entries_shop_created_idx").on(t.shopId, t.createdAt),
    /** P2-15: the admin Overview's platform-wide 30-day activity (a range on created_at alone). */
    index("ledger_entries_created_idx").on(t.createdAt),
    index("ledger_entries_request_idx").on(t.requestId),
    index("ledger_entries_receipt_idx").on(t.receiptId),
    // P2-03 Top 10% by spend: the shop's reversals, subtracted from the gross spend (built CONCURRENTLY, 0040).
    index("ledger_entries_shop_reversal_idx")
      .on(t.shopId)
      .where(sql`${t.type} = 'reversal'`),
    // P1-17 integrity check "reward redeemed twice": a reward's redeem rows by one index probe (P1-D close review).
    index("ledger_entries_redeem_reward_idx")
      .on(sql`(${t.ref}->>'rewardId')`)
      .where(sql`${t.type} = 'redeem'`),
    check(
      "ledger_entries_points_by_type",
      sql`CASE ${t.type}
        WHEN 'earn' THEN ${t.points} > 0
        WHEN 'bonus_streak' THEN ${t.points} > 0
        WHEN 'bonus_referral' THEN ${t.points} > 0
        WHEN 'bonus_game' THEN ${t.points} > 0
        WHEN 'redeem' THEN ${t.points} = 0
        WHEN 'reversal' THEN ${t.points} < 0
        WHEN 'expiry' THEN ${t.points} < 0
        ELSE ${t.points} <> 0 END`,
    ),
    check("ledger_entries_points_bound", sql`abs(${t.points}) <= 100000`),
    check(
      "ledger_entries_idempotency_key_length",
      sql`char_length(${t.idempotencyKey}) BETWEEN 8 AND 100`,
    ),
    check(
      "ledger_entries_ref_shape",
      sql`jsonb_typeof(${t.ref}) = 'object'
        AND ${t.ref} - ARRAY['receiptId', 'requestId', 'rewardId', 'redemptionId', 'reason', 'multiplierPercent', 'base', 'version', 'ingots'] = '{}'::jsonb`,
    ),
  ],
);

export const rewardKind = pgEnum("reward_kind", ["main", "milestone", "game", "other"]);

/**
 * A reward a member unlocked (an ingot's main reward, a milestone). Never revoked. `expires_at` is set by the
 * database at unlock (0034: the end of the London day `reward_valid_days` after it, from the reward's programme
 * version) and never changes; `redeemed_at` is set once, by the team's confirm of a redeem code (P1-16).
 */
export const rewards = pgTable(
  "rewards",
  {
    id: id(),
    membershipId: uuid().notNull(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    kind: rewardKind().notNull(),
    /** The programme's reward text at unlock (shop-written, ≤ 60 in the programme; ≤ 120 here). */
    label: text().notNull(),
    ingotNumber: integer().notNull(),
    milestonePercent: smallint(),
    rewardsVersion: integer().notNull(),
    isMystery: boolean().notNull().default(false),
    requestId: uuid(),
    unlockedAt: tz().notNull().defaultNow(),
    /** Always set by the `rewards_guard` trigger (0034); the default is only a placeholder it replaces. */
    expiresAt: tz().notNull().defaultNow(),
    redeemedAt: tz(),
  },
  (t) => [
    uniqueIndex("rewards_once_per_ingot_uq").on(
      t.membershipId,
      t.ingotNumber,
      t.kind,
      sql`coalesce(${t.milestonePercent}, 0)`,
    ),
    index("rewards_membership_unlocked_idx").on(t.membershipId, t.unlockedAt),
    index("rewards_shop_id_idx").on(t.shopId),
    index("rewards_membership_ready_idx")
      .on(t.membershipId, t.expiresAt)
      .where(sql`${t.redeemedAt} IS NULL`),
    check("rewards_label_length", sql`char_length(${t.label}) BETWEEN 1 AND 120`),
    check(
      "rewards_redeemed_after_unlock",
      sql`${t.redeemedAt} IS NULL OR ${t.redeemedAt} >= ${t.unlockedAt}`,
    ),
    check("rewards_ingot_number_positive", sql`${t.ingotNumber} >= 1`),
    check(
      "rewards_milestone_has_percent",
      sql`(${t.kind} = 'milestone') = (${t.milestonePercent} IS NOT NULL)`,
    ),
  ],
);

export const REDEMPTION_STATUSES = ["live", "voided", "confirmed"] as const;
export type RedemptionStatus = (typeof REDEMPTION_STATUSES)[number];
export const redemptionStatus = pgEnum("redemption_status", REDEMPTION_STATUSES);
export const REDEMPTION_VOID_REASONS = ["regenerated", "left", "erased"] as const;
export const redemptionVoidReason = pgEnum("redemption_void_reason", REDEMPTION_VOID_REASONS);

/**
 * Redeem codes (P1-16, PRODUCT §6; ARCHITECTURE §4; SECURITY §6). The customer's Redeem creates a live code for
 * 15 minutes; the team's confirm turns it into the redemption (`confirmed`, the reward's `redeemed_at`, a 0-gold
 * `redeem` ledger row). The code itself is never stored: `code_hash` is an HMAC of shop + code (purpose
 * `redeem-code`), so nobody reading the table (a team member, a leaked backup) can redeem a live code; the
 * customer sees the code only in the response that made it. One live code per member (generating voids the
 * previous one) and per (shop, hash). Migration 0034 holds the guards, grants and RLS. P3 claims add
 * `offer_claim_id`.
 */
export const redemptionCodes = pgTable(
  "redemption_codes",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /**
     * Pseudonymous after erasure (the membership row stays). FK since P2-13 step H2 (drizzle/0079, validated in
     * 0080): codes are voided, never deleted, so they go only with their membership (tests and the demo reset).
     */
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    /** A reward's code or an offer claim's code, never both (CHECK). */
    rewardId: uuid().references(() => rewards.id, { onDelete: "cascade" }),
    offerClaimId: uuid().references(() => offerClaims.id, { onDelete: "cascade" }),
    /** HMAC-SHA256(redeem-code key, shopId|code), hex; a claim's input also names the membership (P3-06). */
    codeHash: text().notNull(),
    status: redemptionStatus().notNull().default("live"),
    expiresAt: tz().notNull(),
    voidedAt: tz(),
    voidReason: redemptionVoidReason(),
    confirmedBy: uuid(),
    confirmedAt: tz(),
    /** The confirming transaction (database-stamped): the rewards and ledger guards check it. */
    confirmTxId: bigint({ mode: "bigint" }),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("redemption_codes_live_code_uq")
      .on(t.shopId, t.codeHash)
      .where(sql`${t.status} = 'live'`),
    // 0068 (P3-06): one live reward code per member, one live code and one confirm per claim (CONCURRENTLY).
    uniqueIndex("redemption_codes_live_reward_member_uq")
      .on(t.membershipId)
      .where(sql`${t.status} = 'live' AND ${t.rewardId} IS NOT NULL`),
    uniqueIndex("redemption_codes_live_claim_uq")
      .on(t.offerClaimId)
      .where(sql`${t.status} = 'live'`),
    uniqueIndex("redemption_codes_confirmed_claim_uq")
      .on(t.offerClaimId)
      .where(sql`${t.status} = 'confirmed'`),
    index("redemption_codes_offer_claim_idx").on(t.offerClaimId),
    uniqueIndex("redemption_codes_confirmed_reward_uq")
      .on(t.rewardId)
      .where(sql`${t.status} = 'confirmed'`),
    index("redemption_codes_lookup_idx").on(t.shopId, t.codeHash, t.createdAt),
    index("redemption_codes_shop_live_idx")
      .on(t.shopId, t.expiresAt)
      .where(sql`${t.status} = 'live'`),
    index("redemption_codes_reward_idx").on(t.rewardId),
    check("redemption_codes_hash_shape", sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "redemption_codes_one_subject",
      sql`(${t.rewardId} IS NULL) <> (${t.offerClaimId} IS NULL)`,
    ),
    // A reward code lives 15 minutes; a claim code's expiry is its offer's end when issued.
    check(
      "redemption_codes_window",
      sql`CASE WHEN ${t.rewardId} IS NOT NULL THEN ${t.expiresAt} = ${t.createdAt} + interval '15 minutes'
               ELSE ${t.expiresAt} > ${t.createdAt} END`,
    ),
    check(
      "redemption_codes_status_shape",
      sql`CASE ${t.status}
        WHEN 'live' THEN ${t.voidedAt} IS NULL AND ${t.voidReason} IS NULL AND ${t.confirmedAt} IS NULL AND ${t.confirmedBy} IS NULL AND ${t.confirmTxId} IS NULL
        WHEN 'voided' THEN ${t.voidedAt} IS NOT NULL AND ${t.voidReason} IS NOT NULL AND ${t.confirmedAt} IS NULL AND ${t.confirmedBy} IS NULL AND ${t.confirmTxId} IS NULL
        ELSE ${t.voidedAt} IS NULL AND ${t.voidReason} IS NULL AND ${t.confirmedAt} IS NOT NULL AND ${t.confirmedBy} IS NOT NULL AND ${t.confirmTxId} IS NOT NULL END`,
    ),
  ],
);

/** What a receipt shows (snapshot at approval: the PDF renders from this alone, PRODUCT §11). No customer data. */
export type ReceiptData = {
  shopName: string;
  address: string | null;
  vatNumber: string | null;
  requestedAt: string;
  approvedAt: string;
  items: string[];
  amountPence: number | null;
  goldEarned: number;
  bonusGold: number;
  /** The approving team member's initials (≤ 3 letters; DECISIONS 26 Nov). */
  staffInitials: string;
  /** DI-03: a non-UK shop's country, from its row at approval (absent = UK): the receipt's date is on its clock. */
  country?: CountryCode | undefined;
};

export const receipts = pgTable(
  "receipts",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    membershipId: uuid().notNull(),
    requestId: uuid().notNull(),
    /** Per shop, gapless from 1 (`shop_receipt_counters`, locked in the approval transaction). */
    number: integer().notNull(),
    data: jsonb().$type<ReceiptData>().notNull(),
    /** Private storage key of the rendered PDF (the worker sets it). */
    pdfKey: text(),
    /** P2-05 (C-96): the optional receipt photo, an upload this shop's team made for it (purpose `receipt`). */
    photoUploadId: uuid(),
    createdBy: uuid().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("receipts_request_uq").on(t.requestId),
    // One photo, one receipt; also the FK's index (built CONCURRENTLY, drizzle/concurrent/0044_…).
    uniqueIndex("receipts_photo_upload_uq")
      .on(t.photoUploadId)
      .where(sql`${t.photoUploadId} IS NOT NULL`),
    foreignKey({
      name: "receipts_photo_upload_fk",
      columns: [t.photoUploadId, t.shopId],
      foreignColumns: [uploads.id, uploads.shopId],
    }),
    uniqueIndex("receipts_shop_number_uq").on(t.shopId, t.number),
    index("receipts_membership_created_idx").on(t.membershipId, t.createdAt),
    check("receipts_number_positive", sql`${t.number} >= 1`),
    check("receipts_data_object", sql`jsonb_typeof(${t.data}) = 'object'`),
  ],
);

/** The last receipt number of each shop (one row per shop; +1 under a row lock in the approval). */
export const shopReceiptCounters = pgTable(
  "shop_receipt_counters",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    lastNumber: integer().notNull(),
  },
  (t) => [check("shop_receipt_counters_positive", sql`${t.lastNumber} >= 1`)],
);

export const fraudFlagStatus = pgEnum("fraud_flag_status", ["open", "dismissed", "confirmed"]);
/** P4-08: orders the review queue (src/lib/fraud/severity.ts; the SQL twin `fraud_flag_severity`). */
export const fraudFlagSeverity = pgEnum("fraud_flag_severity", FRAUD_SEVERITIES);
/** P4-08: how a flag was closed, incl. the worker's pending and failure states (src/lib/fraud/flags.ts). */
export const fraudFlagResolution = pgEnum("fraud_flag_resolution", FRAUD_RESOLUTIONS);

/**
 * Rule hits for the admin fraud monitor (P1-12; P4-08 adds severity, the parties, the resolution and the screen).
 * Ids and numbers only. Evidence (`rule` … `staffUserId`, `createdAt`) never changes; the monitor's admins set
 * `status`, `resolution`, `resolvedBy`, `contactMessage` through a column grant and `fraud_flags_resolve_guard`;
 * the worker sets `alertedAt` and its final or failed resolutions (migration `p4_08_fraud`).
 */
export const fraudFlags = pgTable(
  "fraud_flags",
  {
    id: id(),
    rule: text().notNull(),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    details: jsonb().$type<Record<string, string | number>>().notNull().default({}),
    status: fraudFlagStatus().notNull().default("open"),
    createdAt: tz().notNull().defaultNow(),
    /** P2-13 step F (C-103): when the flag left `open` (set by the guard trigger); retention counts 24 months from it. */
    closedAt: tz(),
    /**
     * P4-08: the job passes `flagSeverity`; left out, the insert trigger fills it from the SQL twin (`DEFAULT NULL`
     * so the insert type allows that; NOT NULL is checked after the trigger).
     */
    severity: fraudFlagSeverity()
      .notNull()
      .default(sql`NULL`),
    /** P4-08: the shop, the customer the flag is about, the team member involved (insert trigger fills the blanks). */
    shopId: uuid().references(() => shops.id, { onDelete: "set null" }),
    subjectUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    staffUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    resolution: fraudFlagResolution(),
    /** The pending resolution an `action_failed` flag retries (kept by the guard, never by a caller). */
    failedResolution: fraudFlagResolution(),
    resolvedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** "Contact shop": the admin's plain-text message (≤ 500), set once with `shop_contacted`; a failed one keeps it. */
    contactMessage: text(),
    /** C-101: when the `fraud.flag` ops alert went out (a retry alerts only while this is null). */
    alertedAt: tz(),
  },
  (t) => [
    uniqueIndex("fraud_flags_rule_entity_uq").on(t.rule, t.entity, t.entityId),
    index("fraud_flags_status_created_idx").on(t.status, t.createdAt),
    index("fraud_flags_closed_idx")
      .on(t.closedAt)
      .where(sql`${t.closedAt} IS NOT NULL`),
    // P4-08: built concurrently (drizzle/concurrent/0127_fraud_flags_*): the list's queue, filters and the party lookups.
    index("fraud_flags_status_severity_created_idx").on(t.status, t.severity, t.createdAt),
    index("fraud_flags_shop_created_idx").on(t.shopId, t.createdAt),
    index("fraud_flags_subject_idx").on(t.subjectUserId),
    index("fraud_flags_staff_idx").on(t.staffUserId),
    index("fraud_flags_resolved_by_idx").on(t.resolvedBy),
    // FOLLOWUPS 290: the game retention guard's open-flag lookup by session.
    index("fraud_flags_open_session_idx")
      .on(sql`(${t.details}->>'sessionId')`)
      .where(sql`${t.status} = 'open'`),
    check(
      "fraud_flags_resolution_shape",
      sql`(${t.resolution} IS NULL OR ${t.status} <> 'open')
          AND (${t.resolution} IS DISTINCT FROM 'dismissed' OR ${t.status} = 'dismissed')
          AND (${t.contactMessage} IS NULL OR (${t.resolution} IS NOT NULL
               AND (${t.resolution} = 'shop_contacted' OR (${t.resolution} = 'action_failed'
                    AND ${t.failedResolution} IS NOT DISTINCT FROM 'shop_contacted'))
               AND char_length(${t.contactMessage}) BETWEEN 1 AND ${sql.raw(String(FRAUD_CONTACT_MESSAGE_MAX))}
               AND btrim(${t.contactMessage}) <> ''
               AND ${t.contactMessage} !~ '[\\x01-\\x09\\x0B-\\x1F\\x7F]'))`,
    ),
  ],
);

/**
 * P1-13: the points-expiry warnings the daily job sent (PRODUCT §6), one per member, announced expiry date and
 * notice (30 or 7 days). The job's own record that each warning went out once, and when: the notice floor
 * (engine `planExpiry`) measures from `sentAt`. An approved visit moves the expiry date, so warnings for the old
 * date stop counting. Worker-only (RLS on, admin read; the web role holds no write grant).
 */
export const pointsExpiryWarnings = pgTable(
  "points_expiry_warnings",
  {
    id: id(),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    /** The nominal expiry date the warning was for (last approved visit + the shop's expiry months). */
    expiresAt: tz().notNull(),
    daysBefore: smallint().notNull(),
    sentAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("points_expiry_warnings_once_uq").on(t.membershipId, t.expiresAt, t.daysBefore),
    index("points_expiry_warnings_sent_idx").on(t.sentAt),
    check("points_expiry_warnings_days", sql`${t.daysBefore} IN (30, 7)`),
  ],
);
