/**
 * P5-14 fu-A-pwreset (docs/plans/fu-A-pwreset.md; SECURITY §2): an emailed password reset for shop owners, shop staff
 * and admins. One row per link. Only the SHA-256 of the token is stored, put there by the mail job when it sends.
 *
 * Written only by the `password_reset_*` definers (moz_admin_2fa_reset): the web roles hold no right on the table, the
 * worker only the purge after 30 days. A used row is what holds a two-step reset and an invite's enrolment back for
 * 72 h, so a row never changes once it is used or revoked, and none is deleted early (guards).
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, tz } from "./_columns";
import { users } from "./auth";

export const passwordResets = pgTable(
  "password_resets",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `self`: asked for on the sign-in page (shop teams only). `admin`: sent by an admin owner. */
    channel: text({ enum: ["self", "admin"] }).notNull(),
    /** The admin owner who sent it; null for `self`, and once that account is deleted. */
    requestedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** base64url SHA-256 of the raw token (43 characters); null until the mail job makes the token. */
    tokenHash: text(),
    createdAt: tz().notNull().defaultNow(),
    /** 30 minutes after the token was made. */
    expiresAt: tz(),
    /** A provider took the mail; the person's older links ended then. */
    mailedAt: tz(),
    usedAt: tz(),
    /** Set with `used_at`: whether the person had a confirmed second factor, which then predates the reset. */
    factorConfirmed: boolean(),
    revokedAt: tz(),
  },
  (t) => [
    uniqueIndex("password_resets_token_hash_uq").on(t.tokenHash),
    index("password_resets_user_created_idx").on(t.userId, t.createdAt),
    index("password_resets_created_idx").on(t.createdAt),
    index("password_resets_requested_by_idx").on(t.requestedBy),
    check("password_resets_channel", sql`${t.channel} IN ('self', 'admin')`),
    check(
      "password_resets_requested_by_channel",
      sql`${t.requestedBy} IS NULL OR (${t.channel} = 'admin' AND ${t.requestedBy} <> ${t.userId})`,
    ),
    check("password_resets_token_hash_shape", sql`${t.tokenHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check(
      "password_resets_token_expires",
      sql`(${t.tokenHash} IS NULL) = (${t.expiresAt} IS NULL)`,
    ),
    check("password_resets_mailed_token", sql`${t.mailedAt} IS NULL OR ${t.tokenHash} IS NOT NULL`),
    check(
      "password_resets_used_shape",
      sql`(${t.usedAt} IS NULL) = (${t.factorConfirmed} IS NULL) AND (${t.usedAt} IS NULL OR ${t.tokenHash} IS NOT NULL)`,
    ),
    check(
      "password_resets_one_end",
      sql`NOT (${t.usedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL)`,
    ),
  ],
);
