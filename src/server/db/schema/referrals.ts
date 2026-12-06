/**
 * P3-11 Refer a friend (PRODUCT §4, §10; rules `src/lib/referrals.ts`; plan docs/plans/P3-11.md). Migration 0108 adds
 * the guards, RLS, column grants, the attribution definer (`referral_attribute`, owner `moz_referral`), the ledger and
 * rewards guard cases for `bonus_referral`, the erasure trigger and the retention guard.
 *
 * - `referral_settings`: the shop's bonus (gold each, 1–1000) or null = referrals off. The owner writes it.
 * - `referral_codes`: a member's own invite code (one per membership, random, never the member ID).
 * - `referrals`: one per friend's membership (`referee_membership_id` unique): only the definer inserts, the worker's
 *   device screen moves `pending` on, the approval that pays (or lapses) it closes it. Membership ids only.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  REFERRAL_BONUS_MAX,
  REFERRAL_BONUS_MIN,
  REFERRAL_STATUSES,
  REFERRER_OUTCOMES,
} from "@/lib/referrals";
import { id, timestamps, tz } from "./_columns";
import { memberships, shops } from "./core";

const n = (v: number): string => String(v);

export const referralSettings = pgTable(
  "referral_settings",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** Gold for each side of a referral; null = referrals off (no bonus, nothing to share). */
    bonusGold: integer(),
    ...timestamps(),
  },
  (t) => [
    check(
      "referral_settings_bonus",
      sql`${t.bonusGold} IS NULL OR ${t.bonusGold} BETWEEN ${sql.raw(n(REFERRAL_BONUS_MIN))} AND ${sql.raw(n(REFERRAL_BONUS_MAX))}`,
    ),
  ],
);

export const referralCodes = pgTable(
  "referral_codes",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    code: text().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("referral_codes_code_uq").on(t.code),
    uniqueIndex("referral_codes_membership_uq").on(t.membershipId),
    index("referral_codes_shop_idx").on(t.shopId),
    check("referral_codes_code_shape", sql`${t.code} ~ '^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{10}$'`),
  ],
);

export const referrals = pgTable(
  "referrals",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    referrerMembershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    refereeMembershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    status: text({ enum: REFERRAL_STATUSES }).notNull().default("pending"),
    /** Set when the worker's device screen ran (`eligible` or `rejected`). */
    screenedAt: tz(),
    /** `rejected` only: why (a code, never free text). */
    rejectReason: text(),
    /** `rewarded` only: what each side got (the referrer 0 when capped or gone) and why. */
    refereeGold: integer(),
    referrerGold: integer(),
    referrerOutcome: text({ enum: REFERRER_OUTCOMES }),
    /** `rewarded` / `lapsed`: the friend's qualifying approval. */
    requestId: uuid(),
    receiptId: uuid(),
    decidedBy: uuid(),
    decidedAt: tz(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("referrals_referee_uq").on(t.refereeMembershipId),
    index("referrals_referrer_decided_idx").on(t.referrerMembershipId, t.decidedAt),
    index("referrals_shop_status_idx").on(t.shopId, t.status),
    index("referrals_receipt_idx")
      .on(t.receiptId)
      .where(sql`${t.receiptId} IS NOT NULL`),
    index("referrals_retention_idx").on(sql`coalesce(${t.decidedAt}, ${t.createdAt})`),
    check(
      "referrals_status_shape",
      sql`${t.status} IN ('pending', 'eligible', 'rewarded', 'lapsed', 'rejected')
          AND ${t.referrerMembershipId} <> ${t.refereeMembershipId}
          AND (${t.status} = 'pending') = (${t.screenedAt} IS NULL)
          AND (${t.status} = 'rejected') = (${t.rejectReason} IS NOT NULL)
          AND (${t.rejectReason} IS NULL OR ${t.rejectReason} IN ('same_device'))
          AND (${t.status} IN ('rewarded', 'lapsed')) = (${t.decidedAt} IS NOT NULL)
          AND (${t.status} IN ('rewarded', 'lapsed')) = (${t.requestId} IS NOT NULL)
          AND (${t.status} IN ('rewarded', 'lapsed')) = (${t.decidedBy} IS NOT NULL)
          AND (${t.status} = 'rewarded') = (${t.referrerOutcome} IS NOT NULL)
          AND (${t.status} = 'rewarded') = (${t.refereeGold} IS NOT NULL)
          AND (${t.status} = 'rewarded') = (${t.referrerGold} IS NOT NULL)
          AND (${t.status} = 'rewarded') = (${t.receiptId} IS NOT NULL)`,
    ),
    check(
      "referrals_gold",
      sql`(${t.refereeGold} IS NULL OR ${t.refereeGold} BETWEEN ${sql.raw(n(REFERRAL_BONUS_MIN))} AND ${sql.raw(n(REFERRAL_BONUS_MAX))})
          AND (${t.referrerGold} IS NULL OR ${t.referrerGold} = 0 OR ${t.referrerGold} = ${t.refereeGold})
          AND (${t.referrerOutcome} IS NULL OR ${t.referrerOutcome} IN ('paid', 'cap', 'left', 'approver'))
          AND (${t.referrerOutcome} IS NULL OR (${t.referrerOutcome} = 'paid') = (${t.referrerGold} > 0))`,
    ),
  ],
);
