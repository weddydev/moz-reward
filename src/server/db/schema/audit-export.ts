/**
 * P5-07 step C (SECURITY §12; plan docs/plans/p5-07.md rows 8–9, design check HIGH-1/HIGH-2/MED-6): one row per hourly
 * audit export object written to the write-once audit bucket. The newest row's `to_at` is the export watermark and its
 * `last_hash` the chain's anchor; rows are kept for good (≈ 8,800 a year), so a dropped audit month leaves its anchor
 * behind (C-300). Append-only and contiguous (trigger, drizzle/0141): seq n+1 starts where seq n ended, with its last
 * hash. The worker appends and reads; the audit partitions' owner reads it for the retention drop's check. Never the
 * proof itself: `audit:verify` compares the database with the manifests in the locked bucket, not with these hashes.
 */
import { sql } from "drizzle-orm";
import { bigint, check, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { tz } from "./_columns";

export const auditExportBatches = pgTable(
  "audit_export_batches",
  {
    seq: bigint({ mode: "number" }).primaryKey(),
    chainId: uuid().notNull(),
    fromAt: tz().notNull(),
    toAt: tz().notNull(),
    rowCount: integer().notNull(),
    prevHash: text().notNull(),
    lastHash: text().notNull(),
    objectKey: text().notNull().unique(),
    objectSha256: text().notNull(),
    createdAt: tz().notNull().defaultNow(),
  },
  (t) => [
    check("audit_export_batches_seq", sql`${t.seq} >= 1`),
    check("audit_export_batches_count", sql`${t.rowCount} >= 0`),
    check("audit_export_batches_hour", sql`${t.toAt} = ${t.fromAt} + interval '1 hour'`),
    check(
      "audit_export_batches_hashes",
      sql`${t.prevHash} ~ '^[0-9a-f]{64}$' AND ${t.lastHash} ~ '^[0-9a-f]{64}$' AND ${t.objectSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
