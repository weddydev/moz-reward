/**
 * The shop plan state machine (P2-10, PRODUCT §15). Pure: no database, no clock; callers pass the UK day or the
 * instant in (ENGINEERING §8). The daily job (07:00 UK) persists what `nextShopStatus` gives and sends what
 * `dueReminder` gives; every server check and the dashboard banner read `effectiveShopStatus`, so a state turns
 * at exactly 00:00 UK time even before the job has run that morning (DECISIONS 3 Dec "P2-10 plan").
 *
 * Day rule: a plan is paid up to the end of its `expires_on` UK day. `expiring` covers the 14 days before it and
 * the day itself, `grace` the 7 UK days after it, and `restricted` starts on the 8th day after it. `pending`
 * (until activation), `suspended` and `closed` (admin actions) are never moved by dates.
 */
import { shopRedeemable, type ShopStatus } from "./loyalty/redeem";
import { addDays, daysBetween, londonDate } from "./time";
import type { PlanType } from "./billing";

export type { ShopStatus };

/** PRODUCT §15: expiring ≤ 14 days before the expiry; grace for 7 days after it. */
export const PLAN_WINDOWS = { expiringDays: 14, graceDays: 7 } as const;
/** PRODUCT §15: renewal reminders 14, 7 and 1 days before the expiry (each once per expiry date). */
export const REMINDER_DAYS = [14, 7, 1] as const;
export type ReminderDays = (typeof REMINDER_DAYS)[number];

/** The states the plan's dates decide. */
export type DatedStatus = "active" | "expiring" | "grace" | "restricted";

/** What the state machine reads from a `plans` row. Lifetime ⇔ no expiry (the plans CHECK). */
export type PlanDates = { type: PlanType; expiresOn: string | null };

const ADMIN_HELD: ReadonlySet<ShopStatus> = new Set(["pending", "suspended", "closed"]);

/** The date-driven state on a UK day (`YYYY-MM-DD`). Activation and a restore from suspension land here too. */
export function planStatusOn(plan: PlanDates, today: string): DatedStatus {
  if (plan.type === "lifetime") return "active";
  if (plan.expiresOn === null) throw new Error("plan-state: a monthly plan needs an expiry");
  const left = daysBetween(today, plan.expiresOn);
  if (left > PLAN_WINDOWS.expiringDays) return "active";
  if (left >= 0) return "expiring";
  if (left >= -PLAN_WINDOWS.graceDays) return "grace";
  return "restricted";
}

/**
 * The status the shop should have on `today`, given its stored one. Admin-held states (`pending`, `suspended`,
 * `closed`) and a shop with no plan row keep theirs; otherwise the dates decide, so a missed day catches up and a
 * renewal in grace or restricted goes straight back to active. Applying it twice changes nothing.
 */
export function nextShopStatus(
  current: ShopStatus,
  plan: PlanDates | null,
  today: string,
): ShopStatus {
  if (ADMIN_HELD.has(current) || plan === null) return current;
  return planStatusOn(plan, today);
}

/** The status in force at the instant `now` (UK day boundaries), whatever the job has stored so far. */
export function effectiveShopStatus(
  stored: ShopStatus,
  plan: PlanDates | null,
  now: Date,
): ShopStatus {
  return nextShopStatus(stored, plan, londonDate(now));
}

/**
 * The reminder the daily job should send today, or null. A reminder is owed when its day (`expiresOn − n`) has
 * come, the expiry has not passed (`today ≤ expiresOn`), and its day was not already past when this expiry was
 * set (`expirySetOn`: the activation or renewal day), so a short first period only gets the reminders still
 * ahead. Of the owed ones only the nearest to the expiry is sent (a "14 days left" mail is wrong with 5 left),
 * and only if `sent` (this expiry's dedupe rows) doesn't have it: a missed day is caught up once, a second run
 * sends nothing.
 */
export function dueReminder(input: {
  plan: PlanDates;
  expirySetOn: string;
  sent: readonly number[];
  today: string;
}): ReminderDays | null {
  const { plan, expirySetOn, sent, today } = input;
  if (plan.type === "lifetime" || plan.expiresOn === null) return null;
  const expiresOn = plan.expiresOn;
  const left = daysBetween(today, expiresOn);
  if (left < 0) return null;
  let due: ReminderDays | null = null;
  for (const n of REMINDER_DAYS) {
    if (left <= n && addDays(expiresOn, -n) >= expirySetOn) due = n; // ascending urgency: keep the last
  }
  return due !== null && !sent.includes(due) ? due : null;
}

/** Every shop action PRODUCT §15's state matrix rules on (rows of the table plus "Dashboard access"). */
export const PLAN_ACTIONS = [
  "join",
  "customer-request",
  "approve",
  "redeem",
  "offer-claim",
  "offer-create",
  "daily-drop",
  "announcement",
  "push-marketing",
  "push-transactional",
  "game-reward",
  "staff-invite",
  "offer-listing",
  "featured",
  "owner-customer-export",
  "customer-own-export",
  "dashboard-edit",
  "platform-broadcast",
] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

type Cell = boolean | "closure-window";
type MatrixColumn = "active" | "restricted" | "suspended" | "closed";

/**
 * PRODUCT §15's shop state matrix. `expiring` and `grace` read the active column; `pending` allows nothing but a
 * customer's own export. Restricted = read-only dashboard except approvals, redeem and claims: no new offers,
 * Daily Drops, announcements, marketing push, staff invites, Featured or settings/programme edits; existing
 * offers stay listed and claimable until they end. Display-only rows (landing page) live with the landing.
 */
export const PLAN_MATRIX: Record<PlanAction, Record<MatrixColumn, Cell>> = {
  join: { active: true, restricted: true, suspended: false, closed: false },
  "customer-request": { active: true, restricted: true, suspended: false, closed: false },
  approve: { active: true, restricted: true, suspended: false, closed: false },
  redeem: { active: true, restricted: true, suspended: false, closed: "closure-window" },
  "offer-claim": { active: true, restricted: true, suspended: false, closed: false },
  "offer-create": { active: true, restricted: false, suspended: false, closed: false },
  "daily-drop": { active: true, restricted: false, suspended: false, closed: false },
  announcement: { active: true, restricted: false, suspended: false, closed: false },
  "push-marketing": { active: true, restricted: false, suspended: false, closed: false },
  "push-transactional": { active: true, restricted: true, suspended: true, closed: true },
  "game-reward": { active: true, restricted: true, suspended: false, closed: false },
  "staff-invite": { active: true, restricted: false, suspended: false, closed: false },
  "offer-listing": { active: true, restricted: true, suspended: false, closed: false },
  featured: { active: true, restricted: false, suspended: false, closed: false },
  "owner-customer-export": { active: true, restricted: true, suspended: false, closed: false },
  "customer-own-export": { active: true, restricted: true, suspended: true, closed: true },
  "dashboard-edit": { active: true, restricted: false, suspended: false, closed: false },
  // P4-09 (PRODUCT §16 "to all shops' staff", read against this matrix: DECISIONS 12 Dec "P4-09" 3): a platform
  // broadcast reaches only shops in the active column (active, expiring, grace).
  "platform-broadcast": { active: true, restricted: false, suspended: false, closed: false },
};

const columnFor = (status: ShopStatus): MatrixColumn | null => {
  switch (status) {
    case "active":
    case "expiring":
    case "grace":
      return "active";
    case "restricted":
    case "suspended":
    case "closed":
      return status;
    case "pending":
      return null;
  }
};

/**
 * May the shop do `action` in `status` (pass the effective status)? A closed shop's redemptions need its closing
 * time and `now` (30 days, `shopRedeemable`); without them they are refused.
 */
export function planAllows(
  action: PlanAction,
  status: ShopStatus,
  closure?: { closedAt: Date | null; now: Date },
): boolean {
  const column = columnFor(status);
  if (column === null) return action === "customer-own-export";
  const cell = PLAN_MATRIX[action][column];
  if (cell !== "closure-window") return cell;
  return (
    closure !== undefined && shopRedeemable({ status, closedAt: closure.closedAt }, closure.now)
  );
}

/** Why an action is refused in this status, in the shop's words (UK English). */
export function planBlockedMessage(status: ShopStatus): string {
  switch (status) {
    case "restricted":
      return "Your plan has lapsed, so this is paused. Renew your plan to switch it back on.";
    case "suspended":
      return "This shop is suspended. Contact Moz Rewards support for help.";
    case "closed":
      return "This shop has closed.";
    case "pending":
      return "This shop isn't active yet.";
    case "active":
    case "expiring":
    case "grace":
      return "This isn't available right now.";
  }
}
