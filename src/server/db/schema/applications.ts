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
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { CountryCode } from "@/lib/countries";
import type { ApplicationPayload, PlanChoice } from "@/lib/registration-fields";
import { id, timestamps, tz } from "./_columns";

export const applications = pgTable(
  "applications",
  {
    id: id(),
    /** Trimmed and lower-cased by the service; the CHECK keeps it so (the 24-hour rule compares it exactly). */
    /** DI-01: the shop's country, the one source the approval copies (never the payload). */
    country: text().$type<CountryCode>().notNull().default("GB"),
    email: text().notNull(),
    businessName: text().notNull(),
    plan: text().$type<PlanChoice>().notNull(),
    payload: jsonb().$type<ApplicationPayload>().notNull(),
    /** One per form load (the page makes it): a second submit of the same form inserts nothing. */
    submissionId: uuid().notNull().unique(),
    status: text().notNull().default("pending"),
    /** When the applicant ticked "I agree to the Shop Terms and Privacy Policy" (set by the service). */
    termsAcceptedAt: tz().notNull(),
    /**
     * P5-05 (C-132): the Shop Terms version agreed (`SHOP_TERMS_VERSION`, src/lib/consent-versions.ts), set by the
     * service beside `terms_accepted_at` on every new row. NULL on rows from before versions (shown as "v0"); 1–32
     * characters otherwise (0137). The web role's INSERT policy needs a known version (0147, C-313).
     */
    termsVersion: text(),
    /** End of this application's 24-hour duplicate window (default now() + 24 h; exclusion constraint). */
    dedupeUntil: tz()
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    /** Set by the `email:application-received` job once the confirmation went out (it sends at most once). */
    confirmationSentAt: tz(),
    /** P2-09: the admin who approved (activated) or rejected it, and when (both set in the deciding UPDATE). */
    reviewedBy: uuid(),
    reviewedAt: tz(),
    /** Set ⇔ rejected (10–500 characters; it goes into the rejection mail). */
    rejectionReason: text(),
    /** Set ⇔ approved: the shop the activation made (FK deferred: step 1 names it before the shop row exists). */
    shopId: uuid(),
    ...timestamps(),
  },
  (t) => [
    index("applications_status_created_idx").on(t.status, t.createdAt),
    check("applications_email_lower", sql`${t.email} = lower(btrim(${t.email}))`),
    check("applications_email_length", sql`length(${t.email}) BETWEEN 3 AND 254`),
    check("applications_business_name_length", sql`length(${t.businessName}) BETWEEN 1 AND 80`),
    check("applications_country", sql`${t.country} IN ('GB', 'SA', 'IN', 'PK')`),
    check("applications_plan", sql`${t.plan} IN ('monthly', 'lifetime')`),
    check("applications_status", sql`${t.status} IN ('pending', 'approved', 'rejected')`),
    check(
      "applications_payload_shape",
      sql`jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 8192`,
    ),
    check("applications_dedupe_window", sql`${t.dedupeUntil} > ${t.createdAt}`),
    check(
      "applications_terms_version_length",
      sql`char_length(${t.termsVersion}) BETWEEN 1 AND 32`,
    ),
    check(
      "applications_rejected_reason",
      sql`(${t.status} = 'rejected') = (${t.rejectionReason} IS NOT NULL) AND (${t.rejectionReason} IS NULL OR char_length(${t.rejectionReason}) BETWEEN 10 AND 500)`,
    ),
    check(
      "applications_approved_shop",
      sql`(${t.status} = 'approved') = (${t.shopId} IS NOT NULL)`,
    ),
    check("applications_reviewed", sql`(${t.status} = 'pending') = (${t.reviewedAt} IS NULL)`),
    uniqueIndex("applications_shop_uq").on(t.shopId),
  ],
);

export type ApplicationRow = typeof applications.$inferSelect;
