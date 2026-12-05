/**
 * P3-01 private feedback (PRODUCT §7; COMPLIANCE §1). The customer writes it once; nobody edits, hides or deletes it
 * from the app. "Post on Google" stores nothing.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { FeedbackChip } from "@/lib/feedback";
import { id, tz } from "./_columns";
import { memberships, shops } from "./core";
import { receipts } from "./ledger";
import { privateOffers } from "./offer-claims";

export const feedback = pgTable(
  "feedback",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    stars: smallint().notNull(),
    chips: jsonb().$type<FeedbackChip[]>().notNull().default([]),
    note: text(),
    /** P3-02: a review help draft was in the note when it was sent. The draft itself is never stored. */
    aiUsed: boolean().notNull().default(false),
    /** Set when the sheet was opened from a receipt. */
    receiptId: uuid().references(() => receipts.id, { onDelete: "set null" }),
    /** One per submit: a double tap or an offline retry finds the first row. */
    idempotencyKey: uuid().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("feedback_member_key_uq").on(t.membershipId, t.idempotencyKey),
    index("feedback_shop_created_idx").on(t.shopId, t.createdAt),
    index("feedback_membership_created_idx").on(t.membershipId, t.createdAt),
    // The retention purge (24 months).
    index("feedback_created_idx").on(t.createdAt),
    index("feedback_receipt_idx").on(t.receiptId),
    check("feedback_stars", sql`${t.stars} BETWEEN 1 AND 5`),
    check("feedback_note", sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

/** The shop's one reply (P3-03). No app role changes or deletes it; erasing the customer empties `body`. */
export const feedbackReplies = pgTable(
  "feedback_replies",
  {
    feedbackId: uuid()
      .primaryKey()
      .references(() => feedback.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    body: text(),
    /** For the record only: the app can't read it (column grant). */
    repliedBy: uuid().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    index("feedback_replies_shop_idx").on(t.shopId),
    check(
      "feedback_replies_body",
      sql`${t.body} IS NULL OR char_length(${t.body}) BETWEEN 1 AND 500`,
    ),
  ],
);

/**
 * A private offer that reached a customer within 14 days of their feedback at that shop (COMPLIANCE §1). The offer
 * still sends; the moderation queue (P4-04) lists these. Written by the send job only.
 */
export const privateOfferFlags = pgTable(
  "private_offer_flags",
  {
    offerId: uuid().notNull(),
    membershipId: uuid().notNull(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.offerId, t.membershipId] }),
    foreignKey({
      name: "private_offer_flags_recipient_fk",
      columns: [t.offerId, t.membershipId],
      foreignColumns: [privateOffers.offerId, privateOffers.membershipId],
    }).onDelete("cascade"),
    index("private_offer_flags_shop_created_idx").on(t.shopId, t.createdAt),
  ],
);
