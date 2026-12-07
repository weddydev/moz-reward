import "server-only";
import { systemScope } from "@/server/authz/scope";
import { APPLICATION_MAIL_DAILY_CEILING } from "@/server/emails/budget";
import type { EmailProps } from "@/server/emails/registry";
import { type SendDeps, sendTemplateFromJob } from "@/server/emails/send";
import { log } from "@/server/log";
import { firstTimeToday, takeApplicationMailSlot } from "@/server/ops/usage";
import {
  type ApplicationForMail,
  markApplicationConfirmed,
  readApplicationForMail,
} from "@/server/repos/applications";
import { opsAlert } from "@/server/security/alert";

export type CeilingReason = "ceiling" | "counter_unavailable";

export type CeilingDeps = {
  /** Takes one of today's slots and returns how many are taken; default redis-queue. */
  slot?: (now: Date) => Promise<number>;
  /** The once-a-day alert; default `alertApplicationCeilingOnce`. */
  alertOnce?: (now: Date, reason: CeilingReason) => Promise<void>;
};

/**
 * P2-16 (F1 verdict, FOLLOWUPS P2-B close L2): `/join` is an anonymous mail sink, so its confirmations have their
 * own ceiling, APPLICATION_MAIL_DAILY_CEILING a UK day, on top of the shared budget. Over it, or with the counter
 * unreadable, the mail is skipped (fail closed: never a reason to spend the sign-in links' budget), logged and
 * alerted once a day. A slot taken by a send that then fails stays counted (a retry takes another; bounded).
 */
export async function admitApplicationMail(now: Date, deps: CeilingDeps = {}): Promise<boolean> {
  let taken: number | null = null;
  try {
    taken = await (deps.slot ?? takeApplicationMailSlot)(now);
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "application mail counter unreadable",
    );
  }
  if (taken !== null && taken <= APPLICATION_MAIL_DAILY_CEILING) return true;
  const reason: CeilingReason = taken === null ? "counter_unavailable" : "ceiling";
  await (deps.alertOnce ?? alertApplicationCeilingOnce)(now, reason).catch(() => undefined);
  return false;
}

/** One `email.application_ceiling` alert a UK day; Redis down → raised anyway (the alerter's own limits hold). */
export async function alertApplicationCeilingOnce(
  now: Date,
  reason: CeilingReason,
  deps: {
    first?: (name: string, now: Date) => Promise<boolean>;
    raise?: (detail: { ceiling: number; reason: CeilingReason }) => void;
  } = {},
): Promise<void> {
  const once = await (deps.first ?? firstTimeToday)("application-mail-ceiling", now).catch(
    () => true,
  );
  if (!once) return;
  const detail = { ceiling: APPLICATION_MAIL_DAILY_CEILING, reason };
  (
    deps.raise ??
    ((d) => {
      opsAlert("email.application_ceiling", d);
    })
  )(detail);
}

/**
 * Job `email:application-received` (P2-08, PRODUCT §15): the applicant's "we've got your application" mail. The
 * outbox row was written with the application, so a mail outage only delays it (the job retries; over the day's
 * budget it parks to the next UK day, P2-11). Sends at most once: a stamped row is skipped, so a replayed or
 * forged job for the same application sends nothing more. Over its own daily ceiling (P2-16) the mail is skipped
 * and the row stays unstamped; the application is kept and reviewed as usual.
 */
export async function sendApplicationReceived(
  applicationId: string,
  deps: SendDeps & { ceiling?: CeilingDeps } = {},
): Promise<void> {
  const scope = systemScope("email:application-received: the applicant's confirmation mail");
  const app = await readApplicationForMail(scope, applicationId);
  if (!app || app.confirmationSentAt) {
    log().info({ applicationId }, "application confirmation skipped: gone or already sent");
    return;
  }
  const { ceiling, ...sendDeps } = deps;
  const outcome = await sendTemplateFromJob(
    "application-received",
    app.email,
    confirmationProps(app),
    {
      ...sendDeps,
      admit: (now) => admitApplicationMail(now, ceiling),
    },
  );
  if (outcome.status === "dropped") {
    log().warn({ applicationId }, "application confirmation skipped: over today's ceiling");
    return;
  }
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
