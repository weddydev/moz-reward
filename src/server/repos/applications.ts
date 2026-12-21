import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { CountryCode } from "@/lib/countries";
import type { ApplicationPayload } from "@/lib/registration-fields";
import type { PublicScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { applications } from "@/server/db/schema";
import { poolFor, withScope } from "./_base";

/**
 * Shop applications (P2-08). The public side may only append (moz_app has INSERT on the form's columns, no SELECT;
 * 0052); the database keeps one per email per 24 hours (exclusion constraint, raised as 23P01) and one per form
 * load (unique submission_id). The worker reads a row to send its confirmation (system scope).
 */
export const ONE_PER_EMAIL_PER_DAY = "applications_one_per_email_per_day";

/** The unique index behind "one row per form load". */
export const ONE_PER_FORM = "applications_submissionId_unique";

/**
 * Appends the application in the caller's transaction. Refusals come from the database and abort the transaction
 * (the service maps them): the same form again raises 23505 on ONE_PER_FORM; another application from the email
 * inside 24 hours raises 23P01 on ONE_PER_EMAIL_PER_DAY. No ON CONFLICT: Postgres would then need the new row to
 * pass a SELECT policy, and the public scope has none (it never reads the table).
 */
export async function insertApplication(
  scope: PublicScope,
  tx: Transaction,
  row: {
    id: string;
    submissionId: string;
    /** DI-01: the shop's country (applications.country, CHECK-constrained; default the UK); the approval copies it. */
    country?: CountryCode;
    payload: ApplicationPayload;
    termsAcceptedAt: Date;
    /** The Shop Terms version agreed (P5-05, C-132). Required here, not yet by the database: narrowing the web role's INSERT policy to need it is C-313 (P5-14). */
    termsVersion: string;
  },
): Promise<void> {
  // Only the form's columns: the web role has INSERT on those alone (0052, 0137, 0145), so status, times and the confirmation
  // stamp can only be their defaults. Drizzle's insert lists every column, hence the explicit statement.
  await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO ${applications}
          (id, country, email, business_name, plan, payload, submission_id, terms_accepted_at, terms_version)
        VALUES (${row.id}, ${row.country ?? "GB"}, ${row.payload.email}, ${row.payload.businessName}, ${row.payload.plan},
          ${JSON.stringify(row.payload)}::jsonb, ${row.submissionId}, ${row.termsAcceptedAt.toISOString()},
          ${row.termsVersion})`),
    tx,
  );
}

export type ApplicationForMail = {
  email: string;
  ownerName: string;
  businessName: string;
  plan: ApplicationPayload["plan"];
  confirmationSentAt: Date | null;
};

/** The worker's read for the confirmation mail; null when the row is gone. */
export async function readApplicationForMail(
  scope: SystemScope,
  id: string,
): Promise<ApplicationForMail | null> {
  const [row] = await poolFor(scope)
    .select({
      email: applications.email,
      payload: applications.payload,
      businessName: applications.businessName,
      plan: applications.plan,
      confirmationSentAt: applications.confirmationSentAt,
    })
    .from(applications)
    .where(eq(applications.id, id));
  if (!row) return null;
  return {
    email: row.email,
    ownerName: row.payload.ownerName,
    businessName: row.businessName,
    plan: row.plan,
    confirmationSentAt: row.confirmationSentAt,
  };
}

/** Stamps the confirmation once (a second stamp changes nothing). */
export async function markApplicationConfirmed(scope: SystemScope, id: string): Promise<void> {
  await poolFor(scope)
    .update(applications)
    .set({ confirmationSentAt: new Date() })
    .where(and(eq(applications.id, id), isNull(applications.confirmationSentAt)));
}
