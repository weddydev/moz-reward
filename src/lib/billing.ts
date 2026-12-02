/**
 * Shop billing rules (P2-09, PRODUCT §15–16): VAT split, invoice numbers, the activation and payment date windows,
 * and renewal arithmetic. Pure; the database repeats the rules that guard money (migration 0053) and computes the
 * renewal itself under the plan's row lock (DECISIONS 2 Dec "P2-09 design" M3). `renewedExpiry` here only shows the
 * admin what a renewal will do.
 *
 * Dates are UK calendar days as `YYYY-MM-DD` strings (the `date` columns), never instants.
 */
import { formatDate } from "./format-date";

export type PlanType = "monthly" | "lifetime";

/** The longest monthly first period an activation may record, and how far its start may sit from today. */
export const ACTIVATION_LIMITS = { maxMonths: 13, startWindowDays: 30 } as const;
/** Renewal months per payment. */
export const RENEWAL_MONTHS = { min: 1, max: 12 } as const;
/** Pence per payment (£0.01 to £100,000), as the payments CHECK. */
export const AMOUNT_PENCE = { min: 1, max: 10_000_000 } as const;

/**
 * The recorded amount is the total paid. Registered for VAT: net = round(total × 10000 / (10000 + rate)) and
 * VAT is the rest, so net + VAT is always exactly the total.
 */
export function vatSplit(
  totalPence: number,
  rateBps: number,
): { netPence: number; vatPence: number } {
  const netPence = Math.round((totalPence * 10_000) / (10_000 + rateBps));
  return { netPence, vatPence: totalPence - netPence };
}

/** `MOZ-` + the sequence, at least 6 digits, never truncated (the invoices_number_shape CHECK). */
export function invoiceNumber(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1)
    throw new Error(`invoiceNumber: bad sequence ${String(seq)}`);
  return `MOZ-${String(seq).padStart(6, "0")}`;
}

const parse = (day: string): { y: number; m: number; d: number } => {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) throw new Error(`billing: not a date ${day}`);
  return { y, m, d };
};
const fmt = (y: number, m: number, d: number): string =>
  `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayNumber = (day: string): number => {
  const { y, m, d } = parse(day);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** Calendar months later, the day clamped to the month's end (as Postgres `date + interval 'n months'`). */
export function addMonthsClamped(day: string, months: number): string {
  const { y, m, d } = parse(day);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysIn(ny, nm)));
}

/** A renewal's new expiry: `months` from the later of today and the old expiry (the plan may have lapsed). */
export function renewedExpiry(oldExpiry: string, months: number, today: string): string {
  return addMonthsClamped(oldExpiry > today ? oldExpiry : today, months);
}

/** Why the activation's plan dates are refused, or null when they are fine. */
export function activationDatesProblem(
  type: PlanType,
  startsOn: string,
  expiresOn: string | null,
  today: string,
): string | null {
  const offset = dayNumber(startsOn) - dayNumber(today);
  if (Math.abs(offset) > ACTIVATION_LIMITS.startWindowDays) {
    return `The start date must be within ${String(ACTIVATION_LIMITS.startWindowDays)} days of today.`;
  }
  if (type === "lifetime") {
    return expiresOn === null ? null : "A lifetime plan has no expiry date.";
  }
  if (expiresOn === null) return "A monthly plan needs an expiry date.";
  if (expiresOn <= startsOn) return "The expiry date must be after the start date.";
  if (expiresOn > addMonthsClamped(startsOn, ACTIVATION_LIMITS.maxMonths)) {
    return `The first period can be at most ${String(ACTIVATION_LIMITS.maxMonths)} months.`;
  }
  return null;
}

/** Why the paid date is refused (future, or more than a year back), or null. */
export function paidOnProblem(paidOn: string, today: string): string | null {
  if (paidOn > today) return "The paid date can't be in the future.";
  if (paidOn < addMonthsClamped(today, -12)) return "The paid date must be within the last year.";
  return null;
}

const show = (day: string): string => {
  const { y, m, d } = parse(day);
  return formatDate(new Date(Date.UTC(y, m - 1, d, 12)));
};

/** The invoice line: the plan and the period it pays for. */
export function planDescription(
  type: PlanType,
  periodStart: string,
  periodEnd: string | null,
): string {
  return type === "lifetime" || periodEnd === null
    ? `Moz Rewards lifetime plan, from ${show(periodStart)}`
    : `Moz Rewards monthly plan, ${show(periodStart)} to ${show(periodEnd)}`;
}
