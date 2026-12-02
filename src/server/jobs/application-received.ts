import "server-only";
import { systemScope } from "@/server/authz/scope";
import type { EmailProps } from "@/server/emails/registry";
import { type SendDeps, sendTemplateFromJob } from "@/server/emails/send";
import { log } from "@/server/log";
import {
  type ApplicationForMail,
  markApplicationConfirmed,
  readApplicationForMail,
} from "@/server/repos/applications";

/**
 * Job `email:application-received` (P2-08, PRODUCT §15): the applicant's "we've got your application" mail. The
 * outbox row was written with the application, so a mail outage only delays it (the job retries; over the day's
 * budget it parks to the next UK day, P2-11). Sends at most once: a stamped row is skipped, so a replayed or
 * forged job for the same application sends nothing more.
 */
export async function sendApplicationReceived(
  applicationId: string,
  deps: SendDeps = {},
): Promise<void> {
  const scope = systemScope("email:application-received: the applicant's confirmation mail");
  const app = await readApplicationForMail(scope, applicationId);
  if (!app || app.confirmationSentAt) {
    log().info({ applicationId }, "application confirmation skipped: gone or already sent");
    return;
  }
  await sendTemplateFromJob("application-received", app.email, confirmationProps(app), deps);
  await markApplicationConfirmed(scope, applicationId);
}

/** The template's props: the owner's first name, the business and the plan chosen. */
export function confirmationProps(
  app: Pick<ApplicationForMail, "ownerName" | "businessName" | "plan">,
): EmailProps<"application-received"> {
  return {
    firstName: app.ownerName.split(" ")[0] ?? app.ownerName,
    businessName: app.businessName,
    plan: app.plan,
  };
}
