/**
 * P2-12 admin shop actions (PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2). Migration 0057 holds the walls:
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
import { users } from "./auth";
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

/**
 * View as shop (P2-12 step C; plan §3). One row per read-only view an admin owner/support opens of a shop's
 * dashboard: 30 minutes from `started_at` (the database sets both times), at most one open row per admin (a new
 * start ends the older one in the same transaction), ended on exit, on a newer start, lazily once expired, and by a
 * trigger whenever the auth session it was opened from is deleted (sign-out, revoke-all,
 * privilege change); past the admin 2 h cap (which deletes no row) `app_viewas_shop_id()` stops returning its shop.
 * `app_viewas_shop_id()` (migration 0058) is the only reader the shop policies trust: it re-checks every condition
 * on each statement. `auth_session_id` carries no FK: the session row goes first and the trigger closes this one.
 */
export const VIEW_AS_END_REASONS = ["exit", "replaced", "expired", "signed_out"] as const;
export type ViewAsEndReason = (typeof VIEW_AS_END_REASONS)[number];

export const adminViewSessions = pgTable(
  "admin_view_sessions",
  {
    id: id(),
    adminUserId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    authSessionId: uuid().notNull(),
    startedAt: tz().defaultNow().notNull(),
    expiresAt: tz().notNull(),
    endedAt: tz(),
    endReason: text(),
  },
  (t) => [
    uniqueIndex("admin_view_sessions_one_open")
      .on(t.adminUserId)
      .where(sql`${t.endedAt} IS NULL`),
    index("admin_view_sessions_auth_session_idx")
      .on(t.authSessionId)
      .where(sql`${t.endedAt} IS NULL`),
    index("admin_view_sessions_shop_idx").on(t.shopId, t.startedAt),
    check(
      "admin_view_sessions_end_reason",
      sql`${t.endReason} IS NULL OR ${t.endReason} IN ('exit', 'replaced', 'expired', 'signed_out')`,
    ),
    check(
      "admin_view_sessions_ended_together",
      sql`(${t.endedAt} IS NULL) = (${t.endReason} IS NULL)`,
    ),
    check(
      "admin_view_sessions_window",
      sql`${t.expiresAt} = ${t.startedAt} + interval '30 minutes'`,
    ),
  ],
);

export type AdminViewSession = typeof adminViewSessions.$inferSelect;
