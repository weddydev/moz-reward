/**
 * Shop applications from the public `/join` page (P2-08, PRODUCT §15, ARCHITECTURE §3 "applications").
 *
 * Written by an anonymous visitor under the public scope (moz_app: column-level INSERT only, never SELECT), so the
 * database itself keeps the rules a visitor can't be trusted with (migration 0052):
 *  - one application per email in any 24 hours: an exclusion constraint on (email, [created_at, dedupe_until)),
 *    concurrency-safe, with both times set by column defaults the web role can't write;
 *  - one row per form load: `submission_id` is unique (a double submit inserts once);
 *  - no user account: the owner's account is made only when an admin activates the shop (P2-09).
 * `payload` holds the validated form (src/lib/registration.ts `ApplicationPayload`); the columns beside it are the
 * ones queried (email for the 24-hour rule, plan and business name for the admin inbox).
 */
import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import type { ApplicationPayload, PlanChoice } from "@/lib/registration-fields";
import { id, timestamps, tz } from "./_columns";

export const applications = pgTable(
  "applications",
  {
    id: id(),
    /** Trimmed and lower-cased by the service; the CHECK keeps it so (the 24-hour rule compares it exactly). */
    email: text().notNull(),
    businessName: text().notNull(),
    plan: text().$type<PlanChoice>().notNull(),
    payload: jsonb().$type<ApplicationPayload>().notNull(),
    /** One per form load (the page makes it): a second submit of the same form inserts nothing. */
    submissionId: uuid().notNull().unique(),
    status: text().notNull().default("pending"),
    /** When the applicant ticked "I agree to the Shop Terms and Privacy Policy" (set by the service). */
    termsAcceptedAt: tz().notNull(),
    /** End of this application's 24-hour duplicate window (default now() + 24 h; exclusion constraint). */
    dedupeUntil: tz()
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    /** Set by the `email:application-received` job once the confirmation went out (it sends at most once). */
    confirmationSentAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("applications_status_created_idx").on(t.status, t.createdAt),
    check("applications_email_lower", sql`${t.email} = lower(btrim(${t.email}))`),
    check("applications_email_length", sql`length(${t.email}) BETWEEN 3 AND 254`),
    check("applications_business_name_length", sql`length(${t.businessName}) BETWEEN 1 AND 80`),
    check("applications_plan", sql`${t.plan} IN ('monthly', 'lifetime')`),
    check("applications_status", sql`${t.status} IN ('pending', 'approved', 'rejected')`),
    check(
      "applications_payload_shape",
      sql`jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 8192`,
    ),
    check("applications_dedupe_window", sql`${t.dedupeUntil} > ${t.createdAt}`),
  ],
);

export type ApplicationRow = typeof applications.$inferSelect;
