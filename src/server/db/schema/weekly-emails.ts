/**
 * P3-12 weekly owner email (PRODUCT §10; rules `src/lib/weekly-owner-email.ts`; plan `docs/plans/P3-12.md`). One row
 * per shop, owner and reported week, written by `scheduled:weekly-owner-email` with the `email:weekly-owner` job it
 * queues in the same transaction (so a re-run queues nothing twice), claimed (`claimed_at`, migration 0114) while a send
 * is at the provider, and stamped `sent_at` when the mail went.
 * `expires_at` is the next Monday's batch: a mail still unsent then is dropped for that week. Worker-only
 * (migration 0110: RLS forced with the worker's policy, no web grants); ids only, deleted 90 days after the week (COMPLIANCE §2.6).
 */
import { sql } from "drizzle-orm";
import { check, date, index, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { tz } from "./_columns";
import { users } from "./auth";
import { shops } from "./core";

export const weeklyOwnerEmails = pgTable(
  "weekly_owner_emails",
  {
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The Monday (UK) the reported week starts on. */
    weekOf: date({ mode: "string" }).notNull(),
    expiresAt: tz().notNull(),
    sentAt: tz(),
    /**
     * P3-D close M1: the send's claim (a 15-minute lease), taken before the provider call and released if it fails,
     * so a stalled-job redelivery during a send skips instead of mailing the owner twice.
     */
    claimedAt: tz(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.userId, t.weekOf] }),
    index("weekly_owner_emails_user_idx").on(t.userId),
    index("weekly_owner_emails_created_idx").on(t.createdAt),
    check("weekly_owner_emails_monday", sql`extract(isodow FROM ${t.weekOf}) = 1`),
  ],
);
