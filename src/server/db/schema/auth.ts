/**
 * Better Auth tables. Generated with `pnpm exec auth generate` then adapted:
 * uuid ids (UUIDv7 via advanced.database.generateId) and timestamptz everywhere.
 * If you add an auth plugin, regenerate to a scratch file and merge the diff by hand.
 */
import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, timestamps, tz } from "./_columns";

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().default(false).notNull(),
    image: text(),
    twoFactorEnabled: boolean().default(false).notNull(),
    /**
     * P2-13: set while an admin block is open (`account_blocks` holds who, when and why). A blocked or erased
     * account gets no session (auth.ts `session.create.before`) and the shop member lookups don't return it.
     */
    blockedAt: tz(),
    /** P2-13: when the account was erased (anonymised, kept for the pseudonymous ledger; never signs in again). */
    erasedAt: tz(),
    /** P2-13 step F: the latest session start (a trigger on `sessions` sets it); the inactivity review reads it. */
    lastSignInAt: tz(),
    /**
     * P2-13 step F (COMPLIANCE §2.6): set by the daily retention job after 24 months with no sign-in and no ledger
     * entry, for admin review (never an automatic deletion); a sign-in clears it.
     */
    inactiveFlaggedAt: tz(),
    ...timestamps(),
  },
  // Case-insensitive uniqueness in the DB (ENGINEERING §6): Better Auth lowercases, raw inserts might not,
  // so the DB also refuses a mixed-case email outright (audit SEC-M5b).
  (t) => [
    uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`),
    check("users_email_lowercase", sql`${t.email} = lower(${t.email})`),
    /** P2-C close M4: the inactive-account scan walks only stale, unflagged, unerased accounts, in this order. */
    index("users_inactive_scan_idx")
      .on(sql`coalesce(${t.lastSignInAt}, ${t.createdAt})`, t.id)
      .where(sql`${t.inactiveFlaggedAt} IS NULL AND ${t.erasedAt} IS NULL`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    expiresAt: tz().notNull(),
    token: text().notNull().unique(),
    ipAddress: text(),
    userAgent: text(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mfaVerified: boolean().default(false).notNull(),
    ...timestamps(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    // P2-13 step F: the retention purge (30 days after expiry) and the device-signal clean-up (90 days).
    index("sessions_expires_idx").on(t.expiresAt),
    index("sessions_signals_created_idx")
      .on(t.createdAt)
      .where(sql`${t.ipAddress} IS NOT NULL OR ${t.userAgent} IS NOT NULL`),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: tz(),
    refreshTokenExpiresAt: tz(),
    scope: text(),
    password: text(),
    ...timestamps(),
  },
  (t) => [index("accounts_user_id_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: tz().notNull(),
    ...timestamps(),
  },
  (t) => [
    index("verifications_identifier_idx").on(t.identifier),
    index("verifications_expires_idx").on(t.expiresAt),
  ],
);

export const twoFactors = pgTable(
  "two_factors",
  {
    id: id(),
    secret: text().notNull(),
    backupCodes: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: boolean().default(true),
    failedVerificationCount: integer().default(0),
    lockedUntil: tz(),
  },
  (t) => [
    index("two_factors_secret_idx").on(t.secret),
    index("two_factors_user_id_idx").on(t.userId),
  ],
);

export const passkeys = pgTable(
  "passkeys",
  {
    id: id(),
    name: text(),
    publicKey: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer().notNull(),
    deviceType: text().notNull(),
    backedUp: boolean().notNull(),
    transports: text(),
    aaguid: text(),
    createdAt: tz(),
  },
  (t) => [
    index("passkeys_user_id_idx").on(t.userId),
    index("passkeys_credential_id_idx").on(t.credentialID),
    // P5-14 (0177, built in drizzle/concurrent): one credential belongs to one account, also for two at the same moment.
    uniqueIndex("passkeys_credential_id_uq").on(t.credentialID),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  accounts: many(accounts),
  twoFactors: many(twoFactors),
  passkeys: many(passkeys),
}));
export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));
export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
}));
export const twoFactorsRelations = relations(twoFactors, ({ one }) => ({
  user: one(users, { fields: [twoFactors.userId], references: [users.id] }),
}));
export const passkeysRelations = relations(passkeys, ({ one }) => ({
  user: one(users, { fields: [passkeys.userId], references: [users.id] }),
}));
