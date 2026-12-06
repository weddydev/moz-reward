import "server-only";
import { addLondonDays, londonDayStart } from "@/lib/time";

/**
 * The email budget (P2-11, ARCHITECTURE §10 "Email budget"; thresholds DECISIONS 2 Dec 2026). Email goes only to
 * the kinds below; each kind belongs to a class, and near the combined daily cap the classes are shed in order:
 *  - `weekly` (the weekly owner email, P3-12): dropped from 70 % of the cap; also paced at ≤ 150 a day, the rest
 *    waiting for the next day.
 *  - `reminder` (plan reminders): dropped from 80 % (the dashboard banner still shows them).
 *  - `deferrable` (data-request notices, staff invites, shop-account mail): queued to the next UK day from 90 %,
 *    again and again if need be; never dropped (data requests have a one-month legal deadline).
 *    `application_received` (the `/join` confirmation, P2-16 F1) is deferrable too, and also has its own ceiling of
 *    APPLICATION_MAIL_DAILY_CEILING a UK day, checked by its job (`/join` is an anonymous mail sink).
 *  - `critical` (sign-in links, security notices, ops alerts): never dropped or delayed, even past the cap.
 * Pure: the caller passes today's counts (UK day) and the clock.
 */
export const EMAIL_BUDGET_KINDS = [
  "sign_in_link",
  "security_notice",
  "ops_alert",
  "staff_invite",
  "shop_account",
  "data_request",
  "application_received",
  "plan_reminder",
  "weekly_owner_email",
] as const;
export type EmailBudgetKind = (typeof EMAIL_BUDGET_KINDS)[number];

export type EmailBudgetClass = "critical" | "deferrable" | "reminder" | "weekly";

export const BUDGET_CLASS: Readonly<Record<EmailBudgetKind, EmailBudgetClass>> = {
  sign_in_link: "critical",
  security_notice: "critical",
  ops_alert: "critical",
  staff_invite: "deferrable",
  shop_account: "deferrable",
  data_request: "deferrable",
  application_received: "deferrable",
  plan_reminder: "reminder",
  weekly_owner_email: "weekly",
};

/**
 * P2-16 (F1 verdict): `/join` confirmation mails per UK day, whoever applies. Above it (or with the counter down)
 * the mail is skipped, logged and alerted once a day; the application itself is always saved.
 */
export const APPLICATION_MAIL_DAILY_CEILING = 50;

/** Shares of the combined daily cap at which each sheddable class stops being sent today. */
export const SHED_AT = { weekly: 0.7, reminder: 0.8, deferrable: 0.9 } as const;
/** ARCHITECTURE §10: the weekly owner email never takes more than this many sends in one UK day. */
export const WEEKLY_DAILY_PACE = 150;

export function shedThresholds(cap: number): Record<keyof typeof SHED_AT, number> {
  return {
    weekly: Math.floor(cap * SHED_AT.weekly),
    reminder: Math.floor(cap * SHED_AT.reminder),
    deferrable: Math.floor(cap * SHED_AT.deferrable),
  };
}

/** 00:00 Europe/London after `now` (a day across a clock change is 23 or 25 hours long). */
export const nextLondonDayStart = (now: Date): Date => addLondonDays(londonDayStart(now), 1);

export type BudgetDecision =
  { action: "send" } | { action: "drop" } | { action: "defer"; until: Date };

export type BudgetCounts = {
  /** Mails handed to a provider today (UK day), every kind. */
  sentToday: number;
  /** Weekly owner emails sent today (its own pace). */
  weeklyToday: number;
  cap: number;
  now: Date;
};

export function budgetDecision(kind: EmailBudgetKind, c: BudgetCounts): BudgetDecision {
  const t = shedThresholds(c.cap);
  switch (BUDGET_CLASS[kind]) {
    case "critical":
      return { action: "send" };
    case "weekly":
      if (c.sentToday >= t.weekly) return { action: "drop" };
      if (c.weeklyToday >= WEEKLY_DAILY_PACE)
        return { action: "defer", until: nextLondonDayStart(c.now) };
      return { action: "send" };
    case "reminder":
      return c.sentToday >= t.reminder ? { action: "drop" } : { action: "send" };
    case "deferrable":
      return c.sentToday >= t.deferrable
        ? { action: "defer", until: nextLondonDayStart(c.now) }
        : { action: "send" };
  }
}
