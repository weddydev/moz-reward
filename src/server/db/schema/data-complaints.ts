/**
 * Data protection complaints (C-314, P5-01 plan §6 + §13; COMPLIANCE 2.5-01; `docs/compliance/COMPLAINTS_PROCESS.md`).
 * Migration 0140 holds the walls: a customer inserts their own (user_id, about, details) only, and the guard sets
 * every server value (status open, times, `ack_due_at` = 30 days on); an admin owner or support moves it forward
 * only (open → acknowledged → closed) on someone else's complaint, the guard stamping who and when; erasure
 * (`moz_erasure`, trigger on `customer_profiles.erased_at`) removes the text and keeps the record pseudonymous; the
 * retention job deletes a closed complaint 3 years after closure. `acknowledged_by` / `closed_by` carry no FK
 * (like audit_logs) and the web never reads them (design check [22]).
 */
import { sql } from "drizzle-orm";
import { check, index, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { COMPLAINT } from "@/lib/complaints";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";

export const dataComplaintAbout = pgEnum("data_complaint_about", COMPLAINT.abouts);
export const dataComplaintStatus = pgEnum("data_complaint_status", [
  "open",
  "acknowledged",
  "closed",
]);

export const dataComplaints = pgTable(
  "data_complaints",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    about: dataComplaintAbout().notNull(),
    /** Cleaned text (`cleanComplaintText`); NULL only once erasure removed it. */
    details: text(),
    detailsErasedAt: tz(),
    status: dataComplaintStatus().notNull().default("open"),
    /** `created_at + 30 days`, set by the guard (`complaintAckDueAt` mirrors it); the default is only a placeholder. */
    ackDueAt: tz().notNull().defaultNow(),
    acknowledgedAt: tz(),
    acknowledgedBy: uuid(),
    closedAt: tz(),
    closedBy: uuid(),
    ...timestamps(),
  },
  (t) => [
    index("data_complaints_user_idx").on(t.userId, t.createdAt),
    index("data_complaints_unresolved_due_idx")
      .on(t.ackDueAt)
      .where(sql`${t.status} <> 'closed'`),
    index("data_complaints_closed_idx")
      .on(t.closedAt)
      .where(sql`${t.status} = 'closed'`),
    check(
      "data_complaints_details",
      sql`CASE WHEN ${t.details} IS NULL THEN ${t.detailsErasedAt} IS NOT NULL
        ELSE ${t.detailsErasedAt} IS NULL
          AND char_length(${t.details}) BETWEEN ${sql.raw(String(COMPLAINT.minChars))}
            AND ${sql.raw(String(COMPLAINT.maxChars))} END`,
    ),
    check(
      "data_complaints_shape",
      sql`CASE ${t.status}
        WHEN 'open' THEN ${t.acknowledgedAt} IS NULL AND ${t.acknowledgedBy} IS NULL
          AND ${t.closedAt} IS NULL AND ${t.closedBy} IS NULL
        WHEN 'acknowledged' THEN ${t.acknowledgedAt} IS NOT NULL AND ${t.acknowledgedBy} IS NOT NULL
          AND ${t.closedAt} IS NULL AND ${t.closedBy} IS NULL
        ELSE ${t.acknowledgedAt} IS NOT NULL AND ${t.acknowledgedBy} IS NOT NULL
          AND ${t.closedAt} IS NOT NULL AND ${t.closedBy} IS NOT NULL END`,
    ),
  ],
);

export type DataComplaint = typeof dataComplaints.$inferSelect;
