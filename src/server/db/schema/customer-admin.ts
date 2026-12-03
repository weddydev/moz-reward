/**
 * P2-13 admin customer tools (PRODUCT §16–17; plan docs/phases/P2-13-plan.md). Migration 0063 holds the walls:
 *  - `account_blocks`: one open block per user (partial unique index); written only by the SECURITY DEFINER
 *    `admin_block_user` / `admin_unblock_user` (an admin owner/support, never on an admin account), which also set
 *    `users.blocked_at` and delete the user's sessions. The reason lives only here (never in audit meta), so
 *    erasure can null it (design check M9).
 * `blocked_by` / `unblocked_by` carry no FK (like audit_logs): the bare id is pseudonymous.
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, tz } from "./_columns";
import { users } from "./auth";

export const accountBlocks = pgTable(
  "account_blocks",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedAt: tz().defaultNow().notNull(),
    blockedBy: uuid().notNull(),
    /** The admin's reason (10–500 chars); nulled by erasure. */
    reason: text(),
    unblockedAt: tz(),
    unblockedBy: uuid(),
    unblockReason: text(),
  },
  (t) => [
    uniqueIndex("account_blocks_one_open")
      .on(t.userId)
      .where(sql`${t.unblockedAt} IS NULL`),
    index("account_blocks_user_idx").on(t.userId, t.blockedAt),
    check(
      "account_blocks_reason_length",
      sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 10 AND 500`,
    ),
    check(
      "account_blocks_unblock_reason_length",
      sql`${t.unblockReason} IS NULL OR char_length(${t.unblockReason}) BETWEEN 10 AND 500`,
    ),
    check(
      "account_blocks_unblocked_together",
      sql`(${t.unblockedAt} IS NULL) = (${t.unblockedBy} IS NULL)`,
    ),
    check(
      "account_blocks_unblocked_after",
      sql`${t.unblockedAt} IS NULL OR ${t.unblockedAt} >= ${t.blockedAt}`,
    ),
  ],
);

export type AccountBlock = typeof accountBlocks.$inferSelect;
