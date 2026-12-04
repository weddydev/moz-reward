/**
 * P3-06 claims and private offers (PRODUCT §8; plan `docs/phases/P3-06-plan.md` §3). Migration 0068 adds the guards,
 * RLS and column grants. A claim is permanent: it counts towards the offer's stock and the per-customer limit and is
 * never given back. Its code lives in `redemption_codes` and can be replaced.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { OFFER_SEGMENTS } from "@/lib/offers/rules";
import { id, tz } from "./_columns";
import { memberships, shops } from "./core";
import { offers } from "./offers";

const segments = OFFER_SEGMENTS.map((s) => `'${s}'`).join(", ");

export const offerClaims = pgTable(
  "offer_claims",
  {
    id: id(),
    offerId: uuid()
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** No FK, like rewards and redeem codes (pseudonymous after erasure). The guard pins it to the shop. */
    membershipId: uuid().notNull(),
    /** 1..claims_per_customer, set by the guard. */
    seq: smallint().notNull(),
    createdAt: tz().notNull().defaultNow(),
    /** Set once, beside the team's confirm of this claim's code. */
    confirmedAt: tz(),
    confirmedBy: uuid(),
  },
  (t) => [
    uniqueIndex("offer_claims_member_seq_uq").on(t.offerId, t.membershipId, t.seq),
    index("offer_claims_membership_idx").on(t.membershipId, t.createdAt),
    index("offer_claims_shop_created_idx").on(t.shopId, t.createdAt),
    check("offer_claims_seq", sql`${t.seq} BETWEEN 1 AND 10`),
    check(
      "offer_claims_confirm_shape",
      sql`(${t.confirmedAt} IS NULL) = (${t.confirmedBy} IS NULL)`,
    ),
  ],
);

export const PRIVATE_OFFER_STATUSES = ["sent", "accepted", "skipped"] as const;

/**
 * Who received a private offer, and what they decided. The customer reads and decides their own; the shop can't read
 * it (who received one would reveal consent, mute and 18+ state). Only the send job inserts.
 */
export const privateOffers = pgTable(
  "private_offers",
  {
    offerId: uuid()
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    status: text({ enum: PRIVATE_OFFER_STATUSES }).notNull().default("sent"),
    decidedAt: tz(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.offerId, t.membershipId] }),
    index("private_offers_membership_idx").on(t.membershipId, t.createdAt),
    index("private_offers_shop_idx").on(t.shopId),
    check(
      "private_offers_status_shape",
      sql`${t.status} IN ('sent', 'accepted', 'skipped') AND (${t.status} = 'sent') = (${t.decidedAt} IS NULL)`,
    ),
  ],
);

/** What the shop asked for when it sent a private offer: one member, or a segment. The job picks the recipients. */
export const privateOfferTargets = pgTable(
  "private_offer_targets",
  {
    offerId: uuid()
      .primaryKey()
      .references(() => offers.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    membershipId: uuid().references(() => memberships.id, { onDelete: "cascade" }),
    segment: text(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    index("private_offer_targets_shop_idx").on(t.shopId),
    index("private_offer_targets_membership_idx").on(t.membershipId),
    check(
      "private_offer_targets_one",
      sql`(${t.membershipId} IS NULL) <> (${t.segment} IS NULL)
          AND (${t.segment} IS NULL OR ${t.segment} IN (${sql.raw(segments)}))`,
    ),
  ],
);
