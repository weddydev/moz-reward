import "server-only";
import { env } from "@/server/env";
import { type EmailMessage, type EmailProviderName, sendEmail } from "@/server/integrations/email";
import { JobDeferral } from "@/server/jobs/defer";
import { log } from "@/server/log";
import { countWeeklyEmailSent, readEmailCounts } from "@/server/ops/usage";
import { BUDGET_CLASS, type BudgetDecision, budgetDecision, resendLast } from "./budget";
import { EMAIL_TEMPLATES, type EmailProps, type EmailTemplateId } from "./registry";
import { renderEmail } from "./render";

/** For a job that waits while the provider refuses mail (jobs/password-link-retry.ts). */
export { EmailProviderError, refusedOutright } from "@/server/integrations/email";

/**
 * The one way the app sends email (P2-11): a registry template, its props and the recipient. The budget is
 * decided first (budget.ts: critical always sent; reminders dropped, weekly and deferrable mail deferred near
 * the cap), then the template is rendered, then the providers send it (Resend → Brevo failover, P0-19;
 * none for a `noTrackedLinks` template). Props may be
 * a function, so a mail that won't go today never builds its link (e.g. never mints an invite token).
 *
 * Logs name the template, never the address, the props or the body (tokens, names).
 */
export type SendOutcome =
  | { status: "sent"; via: EmailProviderName }
  | { status: "dropped" }
  | { status: "deferred"; until: Date };

type EmailCounts = { sentToday: number; weeklyToday: number; resendToday?: number };

export type SendDeps = {
  now?: Date;
  /** Today's counts (UK day); default redis-queue. */
  counts?: (now: Date) => Promise<EmailCounts>;
  /** Hands the rendered message to the providers; default the configured Resend/Brevo/SMTP sender. */
  deliver?: (message: EmailMessage) => Promise<{ via: EmailProviderName }>;
  cap?: number;
  /** Resend's own share of the day (password links go through Resend only). */
  resendCap?: number;
  appUrl?: string;
  /**
   * A last check after the budget said "send" and before anything is rendered (P2-16: the `/join` confirmation's
   * own daily ceiling, applied by its job). False → the mail is dropped (nothing to retry).
   */
  admit?: (now: Date) => Promise<boolean>;
};

/** Whether the mail goes today, and whether Resend is asked last. A password link needs neither: no counter is read. */
async function decide(
  id: EmailTemplateId,
  deps: SendDeps,
  now: Date,
): Promise<{ decision: BudgetDecision; resendLast: boolean }> {
  const { budget, noTrackedLinks, secretLink = false } = EMAIL_TEMPLATES[id];
  if (noTrackedLinks && BUDGET_CLASS[budget] === "critical")
    return { decision: { action: "send" }, resendLast: false };
  let counts: EmailCounts = { sentToday: 0, weeklyToday: 0 };
  try {
    counts = await (deps.counts ?? readEmailCounts)(now);
  } catch (err) {
    // Fail open: a counter outage must not stop mail (the providers' own daily caps are the backstop).
    log().warn(
      { template: id, errName: err instanceof Error ? err.name : "unknown" },
      "email budget counter unreadable; sending",
    );
  }
  const resendCap = deps.resendCap ?? env().EMAIL_RESEND_DAILY_CAP;
  return {
    decision: budgetDecision(budget, { ...counts, cap: deps.cap ?? env().EMAIL_DAILY_CAP, now }),
    resendLast: resendLast(secretLink, { resendToday: counts.resendToday ?? 0, resendCap }),
  };
}

export async function sendTemplate<T extends EmailTemplateId>(
  id: T,
  to: string,
  props: EmailProps<T> | (() => Promise<EmailProps<T>>),
  deps: SendDeps = {},
): Promise<SendOutcome> {
  const now = deps.now ?? new Date();
  const { decision, resendLast: last } = await decide(id, deps, now);
  const budget = EMAIL_TEMPLATES[id].budget;
  if (decision.action === "drop") {
    log().info({ template: id, budget }, "email dropped: over today's email budget");
    return { status: "dropped" };
  }
  if (decision.action === "defer") {
    log().info(
      { template: id, budget, until: decision.until.toISOString() },
      "email deferred: over today's email budget",
    );
    return { status: "deferred", until: decision.until };
  }
  if (deps.admit && !(await deps.admit(now))) {
    log().info({ template: id, budget }, "email dropped: not admitted by its own ceiling");
    return { status: "dropped" };
  }
  const resolved = typeof props === "function" ? await props() : props;
  const message = await renderEmail(id, resolved, deps.appUrl ? { appUrl: deps.appUrl } : {});
  const { via } = await (deps.deliver ?? sendEmail)({
    kind: id,
    to,
    ...message,
    ...(EMAIL_TEMPLATES[id].noTrackedLinks ? { noTrackedLinks: true } : {}),
    ...(last ? { resendLast: true } : {}),
  });
  if (budget === "weekly_owner_email") countWeeklyEmailSent(now);
  return { status: "sent", via };
}

/**
 * For job handlers: a deferred mail parks the job until the next UK day (JobDeferral → the worker delays the same
 * job and marks its outbox row), so it is retried then and never dropped. A provider error is thrown as is (the
 * job's retries with backoff, then the dead letter and its alert).
 */
export async function sendTemplateFromJob<T extends EmailTemplateId>(
  id: T,
  to: string,
  props: EmailProps<T> | (() => Promise<EmailProps<T>>),
  deps: SendDeps = {},
): Promise<Exclude<SendOutcome, { status: "deferred" }>> {
  const outcome = await sendTemplate(id, to, props, deps);
  if (outcome.status === "deferred") {
    // A few minutes' spread after midnight, so a backlog doesn't all land in the same second.
    const until = new Date(outcome.until.getTime() + Math.floor(Math.random() * 5 * 60_000));
    throw new JobDeferral(until, `email ${id} over today's budget`);
  }
  return outcome;
}
