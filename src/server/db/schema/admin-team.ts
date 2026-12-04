/**
 * P2-15 admin team invites (PRODUCT §2, §16; SECURITY §2; plan docs/phases/P2-15-plan.md §2, design check 4 Dec
 * 2026). Migration 0083 adds the RLS (only an active admin owner reads and writes them), the guard (a web insert is
 * always a `join` invite with exactly 72 h; re-enrolment invites come only from `admin_reset_second_factor`), the
 * invitee-side definers (preview, credential mark, enrolment mark, accept) and the `admin_members` lockdown.
 *
 * Same token shape as staff invites (SHA-256 of 32 random bytes, base64url): the invite page serves both kinds.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { adminRole } from "./core";

/** `join`: a new (or removed) admin joins with `role`. `reenrol`: an active admin re-enrols TOTP after a reset. */
export const adminInviteKind = pgEnum("admin_invite_kind", ["join", "reenrol"]);

export const adminInvites = pgTable(
  "admin_invites",
  {
    id: id(),
    /** Lower-case address the invite was sent to; only the account with this email can accept it. */
    email: text().notNull(),
    role: adminRole().notNull(),
    kind: adminInviteKind().notNull().default("join"),
    /** `reenrol` only: the admin whose second factor was reset. */
    targetUserId: uuid().references(() => users.id, { onDelete: "cascade" }),
    /** base64url SHA-256 of the raw token (43 characters). */
    tokenHash: text().notNull(),
    /** `join` 72 h, `reenrol` 24 h from the (re-)send (design check MEDIUM 8). */
    expiresAt: tz().notNull(),
    invitedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    sendCount: integer().notNull().default(1),
    /** The account that finished TOTP enrolment under this invite, that session, and when (C-07, C-123). */
    enrolledUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    enrolledSessionId: uuid(),
    enrolledAt: tz(),
    /** The account this invite gave a password to (swept back if the invite ends unaccepted). */
    credentialUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    sweptAt: tz(),
    acceptedAt: tz(),
    acceptedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    revokedAt: tz(),
    revokedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("admin_invites_token_hash_uq").on(t.tokenHash),
    // One open invite per address (a closed one stays as history).
    uniqueIndex("admin_invites_open_uq")
      .on(t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    index("admin_invites_created_idx").on(t.createdAt),
    index("admin_invites_invited_by_idx").on(t.invitedBy),
    index("admin_invites_target_user_idx").on(t.targetUserId),
    index("admin_invites_enrolled_user_idx").on(t.enrolledUserId),
    index("admin_invites_credential_user_idx").on(t.credentialUserId),
    index("admin_invites_sweep_idx")
      .on(t.expiresAt)
      .where(
        sql`${t.credentialUserId} IS NOT NULL AND ${t.acceptedAt} IS NULL AND ${t.sweptAt} IS NULL`,
      ),
    index("admin_invites_accepted_by_idx").on(t.acceptedBy),
    index("admin_invites_revoked_by_idx").on(t.revokedBy),
    check(
      "admin_invites_email_lower",
      sql`${t.email} = lower(${t.email}) AND char_length(${t.email}) BETWEEN 3 AND 254`,
    ),
    check("admin_invites_token_hash_shape", sql`${t.tokenHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check("admin_invites_target_by_kind", sql`(${t.kind} = 'join') = (${t.targetUserId} IS NULL)`),
    check("admin_invites_send_count", sql`${t.sendCount} BETWEEN 1 AND 50`),
    check(
      "admin_invites_enrolled_shape",
      sql`(${t.enrolledSessionId} IS NULL) = (${t.enrolledAt} IS NULL)`,
    ),
    check(
      "admin_invites_one_end",
      sql`NOT (${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL)`,
    ),
    check(
      "admin_invites_accepted_shape",
      sql`${t.acceptedBy} IS NULL OR ${t.acceptedAt} IS NOT NULL`,
    ),
  ],
);
