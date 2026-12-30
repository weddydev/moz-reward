/**
 * P2-13 admin customer tools (PRODUCT §16–17; plan docs/phases/P2-13-plan.md). Migration 0071 holds the walls:
 *  - `account_blocks`: one open block per user (partial unique index); written only by the SECURITY DEFINER
 *    `admin_block_user` / `admin_unblock_user` (an admin owner/support, never on an admin account), which also set
 *    `users.blocked_at` and delete the user's sessions. The reason lives only here (never in audit meta), so
 *    erasure can null it (design check M9).
 *  - `data_requests` (step C, plan §5): a customer's export (DSAR) or deletion request, one open per (user, kind),
 *    due one calendar month after it was made, at most 30 days (the guard sets `due_at`). Admin owner/support open one for anyone
 *    but an admin; a customer opens their own. Status, file and link columns belong to the worker (guard); the
 *    emailed link is used through the definer `dsar_link_take`, which stores only the token's hash.
 *  - `account_recoveries` (step D, plan §4): see the table below.
 * `blocked_by` / `unblocked_by` / `requested_by` / `opened_by` / `approved_by` / `cancelled_by` carry no FK (like audit_logs): the bare id is pseudonymous.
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

export const dataRequestKind = pgEnum("data_request_kind", ["export", "deletion"]);
export const dataRequestSource = pgEnum("data_request_source", ["admin", "self", "retention"]);
export const dataRequestStatus = pgEnum("data_request_status", [
  "pending",
  "ready",
  "completed",
  "failed",
  "cancelled",
]);

/** The most downloads one export's emailed link allows (plan §5 [10]). */
export const DSAR_LINK_MAX_DOWNLOADS = 5;

export const dataRequests = pgTable(
  "data_requests",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: dataRequestKind().notNull(),
    source: dataRequestSource().notNull(),
    /** The admin or the customer who asked (`app.user_id`); null for the retention job's requests. */
    requestedBy: uuid(),
    requestedAt: tz().notNull().defaultNow(),
    /**
     * P5-14: when the customer confirmed the deletion of their account on a request somebody else opened
     * (`customer_deletion_start` only, once). Null on every other request, their own included.
     */
    selfConfirmedAt: tz(),
    /** One calendar month after `requested_at` (UTC), at most 30 days, set by the guard (`dataRequestDueAt` mirrors it). */
    dueAt: tz().notNull(),
    status: dataRequestStatus().notNull().default("pending"),
    finishedAt: tz(),
    /** Export only: `dsar/<userId>/<id>.zip` in the private bucket while the file is kept. */
    fileKey: text(),
    /** Export only: SHA-256 (hex) of the emailed link's token; the token itself is never stored. */
    linkTokenHash: text(),
    linkExpiresAt: tz(),
    downloadCount: integer().notNull().default(0),
    sweptAt: tz(),
    /** A short code (e.g. `too_large`), never free text or personal data. */
    failure: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("data_requests_one_open_uq")
      .on(t.userId, t.kind)
      .where(sql`${t.status} = 'pending'`),
    index("data_requests_open_due_idx")
      .on(t.dueAt)
      .where(sql`${t.status} = 'pending'`),
    index("data_requests_user_idx").on(t.userId, t.requestedAt),
    index("data_requests_sweep_idx")
      .on(t.finishedAt)
      .where(sql`${t.fileKey} IS NOT NULL`),
    check("data_requests_requester", sql`(${t.source} = 'retention') = (${t.requestedBy} IS NULL)`),
    check(
      "data_requests_retention_deletes",
      sql`${t.source} <> 'retention' OR ${t.kind} = 'deletion'`,
    ),
    check(
      "data_requests_failure_code",
      sql`${t.failure} IS NULL OR ${t.failure} ~ '^[a-z_]{1,40}$'`,
    ),
    check(
      "data_requests_downloads",
      sql`${t.downloadCount} BETWEEN 0 AND ${sql.raw(String(DSAR_LINK_MAX_DOWNLOADS))}`,
    ),
    check(
      "data_requests_link_together",
      sql`(${t.linkTokenHash} IS NULL) = (${t.linkExpiresAt} IS NULL)
        AND (${t.linkTokenHash} IS NULL OR ${t.linkTokenHash} ~ '^[0-9a-f]{64}$')`,
    ),
    check(
      "data_requests_deletion_no_file",
      sql`${t.kind} = 'export' OR (${t.fileKey} IS NULL AND ${t.linkTokenHash} IS NULL
        AND ${t.downloadCount} = 0 AND ${t.status} IN ('pending', 'completed', 'cancelled'))`,
    ),
    check(
      "data_requests_shape",
      sql`CASE ${t.status}
        WHEN 'pending' THEN ${t.finishedAt} IS NULL AND ${t.fileKey} IS NULL AND ${t.failure} IS NULL
          AND ${t.linkTokenHash} IS NULL AND ${t.sweptAt} IS NULL
        WHEN 'ready' THEN ${t.finishedAt} IS NOT NULL AND ${t.failure} IS NULL
          AND (${t.fileKey} IS NULL) = (${t.sweptAt} IS NOT NULL)
        WHEN 'failed' THEN ${t.finishedAt} IS NOT NULL AND ${t.failure} IS NOT NULL AND ${t.fileKey} IS NULL
        ELSE ${t.finishedAt} IS NOT NULL AND ${t.failure} IS NULL AND ${t.fileKey} IS NULL END`,
    ),
  ],
);

export type DataRequest = typeof dataRequests.$inferSelect;

export const accountRecoveryStatus = pgEnum("account_recovery_status", [
  "open",
  "approved",
  "cancelled",
  "completed",
  "failed",
]);
export const accountRecoveryCancelSource = pgEnum("account_recovery_cancel_source", [
  "admin",
  "old_email",
  "customer",
  "erasure",
  "system",
]);

/**
 * `account_recoveries` (step D, plan §4; migration 0073): moving a customer who lost their Google/email access to a
 * new login email. One admin opens it after three proofs (member ID, phone, last shop), the new address confirms
 * through its own link, a second admin approves, then a 72 h hold with a cancel link to the old address; the
 * worker completes it. Every write goes through the `moz_account_recovery` definers or the worker; the guard keeps
 * the transitions. A finished row keeps only `new_email_key` and the masked address (`new_email` nulled), and
 * `old_email` only until the "email changed" notice to the old address has gone out.
 */
export const accountRecoveries = pgTable(
  "account_recoveries",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The new login email (lower-case) while the request is live; null once it ends. */
    newEmail: text(),
    /** `emailKey(newEmail)` (HMAC): one live request per new address, kept after the address is gone. */
    newEmailKey: text().notNull(),
    newEmailMasked: text().notNull(),
    /** SHA-256 (hex) of the new address's confirm link token (minted by the mail job; single use). */
    confirmTokenHash: text(),
    newEmailConfirmedAt: tz(),
    openedBy: uuid().notNull(),
    openedAt: tz().notNull().defaultNow(),
    approvedBy: uuid(),
    approvedAt: tz(),
    holdUntil: tz(),
    /**
     * When the old-address notice (with its cancel link) last went (the mail job, on success; 0075). Completion
     * waits for it and for 72 h after it, so an address never moves without the old one being told.
     */
    noticeSentAt: tz(),
    /** SHA-256 (hex) of the old address's cancel link token (minted by the notice mail job). */
    cancelTokenHash: text(),
    cancelledAt: tz(),
    cancelledBy: uuid(),
    cancelSource: accountRecoveryCancelSource(),
    /** When it completed or failed. */
    completedAt: tz(),
    /** Completed only: the old address, until its "email changed" notice is sent (then nulled; 7 days at most). */
    oldEmail: text(),
    /** A short code (e.g. `email_taken`), never free text or personal data. */
    failure: text(),
    status: accountRecoveryStatus().notNull().default("open"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("account_recoveries_one_live_uq")
      .on(t.userId)
      .where(sql`${t.status} IN ('open', 'approved')`),
    uniqueIndex("account_recoveries_email_live_uq")
      .on(t.newEmailKey)
      .where(sql`${t.status} IN ('open', 'approved')`),
    index("account_recoveries_due_idx")
      .on(t.holdUntil)
      .where(sql`${t.status} = 'approved'`),
    index("account_recoveries_open_idx")
      .on(t.openedAt)
      .where(sql`${t.status} = 'open'`),
    index("account_recoveries_user_idx").on(t.userId, t.openedAt),
    check(
      "account_recoveries_two_admins",
      sql`${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.openedBy}`,
    ),
    check(
      "account_recoveries_hashes",
      sql`(${t.confirmTokenHash} IS NULL OR ${t.confirmTokenHash} ~ '^[0-9a-f]{64}$')
        AND (${t.cancelTokenHash} IS NULL OR ${t.cancelTokenHash} ~ '^[0-9a-f]{64}$')
        AND ${t.newEmailKey} ~ '^[A-Za-z0-9_-]{22}$'`,
    ),
    check(
      "account_recoveries_failure_code",
      sql`${t.failure} IS NULL OR ${t.failure} ~ '^[a-z_]{1,40}$'`,
    ),
    check(
      "account_recoveries_email_lower",
      sql`(${t.newEmail} IS NULL OR ${t.newEmail} = lower(${t.newEmail}))
        AND (${t.oldEmail} IS NULL OR ${t.status} = 'completed')`,
    ),
    check(
      "account_recoveries_canceller",
      sql`${t.cancelSource} IS NULL OR (${t.cancelSource} IN ('admin', 'customer')) = (${t.cancelledBy} IS NOT NULL)`,
    ),
    check(
      "account_recoveries_shape",
      sql`CASE ${t.status}
        WHEN 'open' THEN ${t.newEmail} IS NOT NULL AND ${t.approvedBy} IS NULL AND ${t.approvedAt} IS NULL
          AND ${t.holdUntil} IS NULL AND ${t.cancelTokenHash} IS NULL AND ${t.cancelledAt} IS NULL
          AND ${t.cancelSource} IS NULL AND ${t.completedAt} IS NULL AND ${t.failure} IS NULL
        WHEN 'approved' THEN ${t.newEmail} IS NOT NULL AND ${t.approvedBy} IS NOT NULL AND ${t.approvedAt} IS NOT NULL
          AND ${t.holdUntil} IS NOT NULL AND ${t.newEmailConfirmedAt} IS NOT NULL AND ${t.confirmTokenHash} IS NULL
          AND ${t.cancelledAt} IS NULL AND ${t.cancelSource} IS NULL AND ${t.completedAt} IS NULL AND ${t.failure} IS NULL
        WHEN 'cancelled' THEN ${t.newEmail} IS NULL AND ${t.confirmTokenHash} IS NULL AND ${t.cancelTokenHash} IS NULL
          AND ${t.cancelledAt} IS NOT NULL AND ${t.cancelSource} IS NOT NULL AND ${t.completedAt} IS NULL
          AND ${t.failure} IS NULL
        WHEN 'completed' THEN ${t.newEmail} IS NULL AND ${t.confirmTokenHash} IS NULL AND ${t.cancelTokenHash} IS NULL
          AND ${t.approvedBy} IS NOT NULL AND ${t.completedAt} IS NOT NULL AND ${t.cancelledAt} IS NULL
          AND ${t.failure} IS NULL
        ELSE ${t.newEmail} IS NULL AND ${t.confirmTokenHash} IS NULL AND ${t.cancelTokenHash} IS NULL
          AND ${t.approvedBy} IS NOT NULL AND ${t.completedAt} IS NOT NULL AND ${t.cancelledAt} IS NULL
          AND ${t.failure} IS NOT NULL END`,
    ),
  ],
);

export type AccountRecovery = typeof accountRecoveries.$inferSelect;

/**
 * `erasure_notices` (step E, plan §6; migration 0074): the erased account's old address, kept only until the
 * `deletion-confirmed` mail has gone to it (the job deletes the row; the DSAR sweep removes any left after 7 days).
 * Written by the erasure definer in the erasure's transaction, read and deleted by the worker; no web access. The
 * outbox payload carries the request id only (registry rule: ids, never addresses).
 */
export const erasureNotices = pgTable(
  "erasure_notices",
  {
    requestId: uuid()
      .primaryKey()
      .references(() => dataRequests.id, { onDelete: "cascade" }),
    email: text().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    index("erasure_notices_created_idx").on(t.createdAt),
    check(
      "erasure_notices_email_shape",
      sql`${t.email} = lower(${t.email}) AND char_length(${t.email}) BETWEEN 3 AND 254`,
    ),
  ],
);
