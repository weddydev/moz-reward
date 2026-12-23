/**
 * P2-04 staff invites (PRODUCT §2, §14 Staff; SECURITY §2; security design check 30 Nov 2026, in the P2-04 brief).
 * Migration 0042 adds the RLS (only the shop's owner reads and writes its invites), the definers the invitee side
 * goes through (preview, enrolment mark, accept), the last-owner wall on shop_staff and the C-25 session
 * revocation when a password credential is added to an existing user.
 *
 * Only the SHA-256 of the 32-byte token is stored (`token_hash`); the raw token exists in the owner's request and
 * the email only. Resend replaces the hash and the expiry in one UPDATE, so the old link stops working.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { shopStaffRole, shops } from "./core";

/**
 * `join`: a person joins the shop's team. `reenrol` (P5-14, migration 0153): an active member sets up their second
 * factor again after an admin owner's reset; only `admin_reset_staff_second_factor` creates one (guard).
 */
export const staffInviteKind = pgEnum("staff_invite_kind", ["join", "reenrol"]);

export const staffInvites = pgTable(
  "staff_invites",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** Lower-case address the invite was sent to; only the account with this email can accept it. */
    email: text().notNull(),
    role: shopStaffRole().notNull(),
    kind: staffInviteKind().notNull().default("join"),
    /** `reenrol` only: the member whose second factor was reset. Like `kind`, it never changes (guard). */
    targetUserId: uuid().references(() => users.id, { onDelete: "cascade" }),
    /** Staff: gold one award may carry without owner approval (1..award_cap().gold). Owners: null. */
    perAwardLimit: integer(),
    canRevealPhone: boolean().notNull().default(false),
    /** base64url SHA-256 of the raw token (43 characters). */
    tokenHash: text().notNull(),
    expiresAt: tz().notNull(),
    invitedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Times the owner re-sent it (each one a new token). */
    sendCount: integer().notNull().default(1),
    /**
     * The account that finished TOTP enrolment under this invite, the session that enrolment created, and when.
     * Set only by the enrolment hook on a successful verify carrying this invite; the accept then needs no extra
     * sign-in, but only from that very session and within an hour (design check 30 Nov, Q1).
     */
    enrolledUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    enrolledSessionId: uuid(),
    enrolledAt: tz(),
    /**
     * The account this invite gave a password to (new account, or a customer's). If the invite ends without being
     * accepted and the account has no team role and no other open invite, the sweep removes that password and
     * authenticator again, so a customer is never left locked out of email-link sign-in (design check MEDIUM 4).
     */
    credentialUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Set by the sweep once it has looked at a closed or expired invite's credential (done, nothing to do). */
    sweptAt: tz(),
    acceptedAt: tz(),
    acceptedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    revokedAt: tz(),
    revokedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("staff_invites_token_hash_uq").on(t.tokenHash),
    // One open invite per address per shop (an expired one is revoked when the owner invites again).
    uniqueIndex("staff_invites_open_uq")
      .on(t.shopId, t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    index("staff_invites_shop_created_idx").on(t.shopId, t.createdAt),
    index("staff_invites_email_open_idx")
      .on(t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    index("staff_invites_invited_by_idx").on(t.invitedBy),
    index("staff_invites_target_user_idx").on(t.targetUserId),
    index("staff_invites_enrolled_user_idx").on(t.enrolledUserId),
    index("staff_invites_credential_user_idx").on(t.credentialUserId),
    index("staff_invites_sweep_idx")
      .on(t.expiresAt)
      .where(
        sql`${t.credentialUserId} IS NOT NULL AND ${t.acceptedAt} IS NULL AND ${t.sweptAt} IS NULL`,
      ),
    index("staff_invites_accepted_by_idx").on(t.acceptedBy),
    index("staff_invites_revoked_by_idx").on(t.revokedBy),
    check(
      "staff_invites_email_lower",
      sql`${t.email} = lower(${t.email}) AND char_length(${t.email}) BETWEEN 3 AND 254`,
    ),
    check("staff_invites_token_hash_shape", sql`${t.tokenHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check(
      "staff_invites_limit_by_role",
      sql`(${t.role} = 'owner' AND ${t.perAwardLimit} IS NULL) OR (${t.role} = 'staff' AND ${t.perAwardLimit} > 0)`,
    ),
    check("staff_invites_target_by_kind", sql`(${t.kind} = 'join') = (${t.targetUserId} IS NULL)`),
    check("staff_invites_send_count", sql`${t.sendCount} BETWEEN 1 AND 50`),
    check(
      "staff_invites_enrolled_shape",
      sql`(${t.enrolledSessionId} IS NULL) = (${t.enrolledAt} IS NULL)`,
    ),
    check(
      "staff_invites_one_end",
      sql`NOT (${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL)`,
    ),
    check(
      "staff_invites_accepted_shape",
      // accepted_by is set with accepted_at; it may later go null (the account was erased, ON DELETE SET NULL).
      sql`${t.acceptedBy} IS NULL OR ${t.acceptedAt} IS NOT NULL`,
    ),
  ],
);
