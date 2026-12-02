import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";
import { applications } from "@/server/db/schema";
import { sendTemplate } from "@/server/emails/send";
import { confirmationProps } from "@/server/jobs/application-received";

/**
 * Test-only (APP_ENV=test): the worker's `email:application-received` for E2E, which runs no worker (and the web
 * process has no system pool). Sends the same template with the same props (`confirmationProps`) for the email's
 * newest unconfirmed application and stamps it, as the job does; the job itself is covered by
 * tests/integration/registration.test.ts.
 */
export async function sendPendingApplicationMail(email: string): Promise<boolean> {
  const [row] = await db()
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.email, email.trim().toLowerCase()),
        isNull(applications.confirmationSentAt),
      ),
    )
    .orderBy(desc(applications.createdAt))
    .limit(1);
  if (!row) return false;
  await sendTemplate(
    "application-received",
    row.email,
    confirmationProps({
      ownerName: row.payload.ownerName,
      businessName: row.businessName,
      plan: row.plan,
    }),
  );
  await db()
    .update(applications)
    .set({ confirmationSentAt: new Date() })
    .where(eq(applications.id, row.id));
  return true;
}
