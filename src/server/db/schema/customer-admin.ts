/**
 * P2-13 admin customer tools (PRODUCT §16–17; plan docs/phases/P2-13-plan.md). Migration 0063 holds the walls:
 *  - `account_blocks`: one open block per user (partial unique index); written only by the SECURITY DEFINER
 *    `admin_block_user` / `admin_unblock_user` (an admin owner/support, never on an admin account), which also set
 *    `users.blocked_at` and delete the user's sessions. The reason lives only here (never in audit meta), so
 *    erasure can null it (design check M9).
 *  - `data_requests` (step C, plan §5): a customer's export (DSAR) or deletion request, one open per (user, kind),
 *    due one calendar month after it was made (the guard sets `due_at`). Admin owner/support open one for anyone
 *    but an admin; a customer opens their own. Status, file and link columns belong to the worker (guard); the
 *    emailed link is used through the definer `dsar_link_take`, which stores only the token's hash.
 * `blocked_by` / `unblocked_by` / `requested_by` carry no FK (like audit_logs): the bare id is pseudonymous.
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
    /** One calendar month after `requested_at` (UTC), set by the guard (`dataRequestDueAt` mirrors it). */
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
