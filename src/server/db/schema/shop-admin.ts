/**
 * P2-12 admin shop actions (PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2). Migration 0056 holds the walls:
 *  - `shops_status_guard`: an admin owner/support moves a shop between the dated states and `suspended`, only an
 *    admin owner closes it, nothing leaves `closed`, the worker moves dated states only and alone stamps
 *    `archived_at`;
 *  - one open suspension per shop (partial unique index); an admin owner/support opens it (RLS + guard: now(),
 *    their own id), the shop's team reads its own; the restore columns are written only by
 *    `restore_shop_rewards` (SECURITY DEFINER, owned by the NOLOGIN `moz_reward_pause`), which in the same call
 *    moves every still-valid unredeemed reward's `expires_at` on by the time suspended (C-109).
 * `suspended_by` / `restored_by` carry no FK (like audit_logs): the bare id is pseudonymous and an erased admin
 * can't be nulled out of the history.
 */
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, tz } from "./_columns";
import { shops } from "./core";

export const shopSuspensions = pgTable(
  "shop_suspensions",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    suspendedAt: tz().defaultNow().notNull(),
    suspendedBy: uuid().notNull(),
    reason: text().notNull(),
    restoredAt: tz(),
    restoredBy: uuid(),
    /** The restore's reason, or the closure's when a suspended shop is closed (the suspension ends with it). */
    restoreReason: text(),
  },
  (t) => [
    uniqueIndex("shop_suspensions_one_open")
      .on(t.shopId)
      .where(sql`${t.restoredAt} IS NULL`),
    index("shop_suspensions_shop_idx").on(t.shopId, t.suspendedAt),
    check("shop_suspensions_reason_length", sql`char_length(${t.reason}) BETWEEN 10 AND 500`),
    check(
      "shop_suspensions_restore_reason_length",
      sql`${t.restoreReason} IS NULL OR char_length(${t.restoreReason}) BETWEEN 10 AND 500`,
    ),
    check(
      "shop_suspensions_restored_together",
      sql`(${t.restoredAt} IS NULL) = (${t.restoredBy} IS NULL) AND (${t.restoredAt} IS NULL) = (${t.restoreReason} IS NULL)`,
    ),
    check(
      "shop_suspensions_restored_after",
      sql`${t.restoredAt} IS NULL OR ${t.restoredAt} >= ${t.suspendedAt}`,
    ),
  ],
);

export type ShopSuspension = typeof shopSuspensions.$inferSelect;
