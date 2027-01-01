/**
 * Shop billing rules (P2-09, PRODUCT §15–16): VAT split, invoice numbers, the activation and payment date windows,
 * and renewal arithmetic. Pure; the database repeats the rules that guard money (migration 0053) and computes the
 * renewal itself under the plan's row lock (DECISIONS 2 Dec "P2-09 design" M3). `renewedExpiry` here only shows the
 * admin what a renewal will do.
 *
 * Dates are UK calendar days as `YYYY-MM-DD` strings (the `date` columns), never instants.
 */
import { z } from "zod";
import { formatDate } from "./format-date";
import { TEMPLATE_IDS } from "./loyalty/programme";
import { CURRENCIES, type Currency, CURRENCY_INFO, formatMoney, LISTING_PRICE_MAX } from "./money";

export type PlanType = "monthly" | "lifetime";

/** The longest monthly first period an activation may record, and how far its start may sit from today. */
export const ACTIVATION_LIMITS = { maxMonths: 13, startWindowDays: 30 } as const;
/** Renewal months per payment. */
export const RENEWAL_MONTHS = { min: 1, max: 12 } as const;
/** Pence per payment in pounds (£0.01 to £100,000), as the payments CHECK. */
export const AMOUNT_PENCE = { min: 1, max: 10_000_000 } as const;
/** The most one payment may be, in the currency's minor units (IC-5: the CHECKs of 0165). */
export const amountMax = (currency: Currency): number => LISTING_PRICE_MAX[currency];

/**
 * An amount of money in some currency's minor units: the outer bounds every input has. The form's own currency then
 * sets the real maximum (`amountMax`), in words.
 */
export const AMOUNT_INPUT = z
  .number()
  .int()
  .min(AMOUNT_PENCE.min, "Enter an amount above zero.")
  .max(Math.max(...Object.values(LISTING_PRICE_MAX)), "That amount is too large.");

/**
 * The currency the form showed beside the amount (IC-5, M1). It decides nothing: the payment's currency is always the
 * shop's own, and a form that showed another one is refused. A form from before IC-5 names none: it showed pounds.
 */
export const SHOWN_CURRENCY = z.enum(CURRENCIES).default("GBP");

/** Why an amount typed beside `shown` can't be recorded in `actual`, or null (M1: £299 never becomes SAR 299). */
export const shownCurrencyProblem = (shown: Currency, actual: Currency): string | null =>
  shown === actual
    ? null
    : `This amount is in ${CURRENCY_INFO[actual].sign}, but the page showed ${CURRENCY_INFO[shown].sign}. Please reload the page and try again.`;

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

/** A `YYYY-MM-DD` day as the UK shows it (`7 Dec 2026`), whatever the server's zone. */
export const formatDay = (day: string): string => {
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
    ? `Moz Rewards lifetime plan, from ${formatDay(periodStart)}`
    : `Moz Rewards monthly plan, ${formatDay(periodStart)} to ${formatDay(periodEnd)}`;
}

/** A new shop's slug (DECISIONS 3 Dec "P2-09 build" (4)): the name in kebab case, then the unique shop code. */
export function shopSlug(name: string, shopCode: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return `${base || "shop"}-${shopCode.toLowerCase()}`;
}

// ── Inputs (the admin actions parse these; the services parse them again) ─────────────────────────────────────

const day = z.iso.date();
const reference = z
  .string()
  .trim()
  .max(80, "Use 80 characters or fewer.")
  .transform((v) => (v === "" ? null : v))
  .nullable();

export const PAYMENT_INPUT = z
  .object({
    /** Minor units of the shop's currency. */
    amountPence: AMOUNT_INPUT,
    shownCurrency: SHOWN_CURRENCY,
    method: z.enum(["bank_transfer", "card", "cash", "other"]),
    reference,
    paidOn: day,
  })
  .strict()
  .superRefine((v, ctx) => {
    const max = amountMax(v.shownCurrency);
    if (v.amountPence > max) {
      ctx.addIssue({
        code: "custom",
        path: ["amountPence"],
        message: `Enter an amount up to ${formatMoney(max, v.shownCurrency)}.`,
      });
    }
  });

const TAX_NUMBER_MESSAGE = "Enter a tax number of 5 to 20 letters, digits or hyphens.";
export const UK_TAX_NUMBER_MESSAGE = "Only a shop outside the UK has a tax number here.";

/**
 * A shop's tax number outside the UK (VAT, GST or NTN; IC-5): stored upper-case without spaces, as the CHECK of 0165;
 * an empty field is none. Checked for its shape only: the three countries' numbers share no other rule.
 */
export const TAX_NUMBER = z
  .string()
  .max(60, TAX_NUMBER_MESSAGE)
  .transform((v) => v.replace(/\s+/g, ""))
  .refine((v) => v === "" || /^[A-Z0-9-]{5,20}$/i.test(v), TAX_NUMBER_MESSAGE)
  .transform((v) => (v === "" ? null : v.toUpperCase()));

export const ACTIVATION_INPUT = z
  .object({
    /** Lower-cased like every admin action's id, so the step-up grant is bound to the id as the database has it. */
    applicationId: z.uuid().transform((id) => id.toLowerCase()),
    plan: z.enum(["monthly", "lifetime"]),
    startsOn: day,
    expiresOn: day.nullable(),
    payment: PAYMENT_INPUT,
    template: z.enum(TEMPLATE_IDS),
    tagUid: z.string().trim().min(1, "Enter the NFC tag ID.").max(64),
    /** Outside the UK only, and optional there. */
    taxNumber: TAX_NUMBER.nullable().default(null),
  })
  .strict();
export type ActivationInput = z.input<typeof ACTIVATION_INPUT>;

export const RENEWAL_INPUT = z
  .object({
    shopId: z.uuid(),
    /** One per renewal dialog: a retry or double submit of the same renewal is recorded once (CR-H1). */
    requestId: z.uuid(),
    months: z.number().int().min(RENEWAL_MONTHS.min).max(RENEWAL_MONTHS.max),
    payment: PAYMENT_INPUT,
  })
  .strict();
export type RenewalInput = z.input<typeof RENEWAL_INPUT>;

export const REJECTION_REASON = { min: 10, max: 500 } as const;
export const NOTE_MAX = 2000;

const VAT_NUMBER_MESSAGE = "Enter a UK VAT number, like GB123456789.";

/** The supplier's invoice details (H2), as the invoice_settings CHECKs. */
export const INVOICE_SETTINGS_INPUT = z
  .object({
    supplierName: z.string().trim().min(1, "Enter the company name.").max(120),
    supplierAddress: z.string().trim().min(1, "Enter the registered address.").max(400),
    companyNumber: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{8}$/, "A company number is 8 letters or digits."),
    vatRegistered: z.boolean(),
    vatNumber: z
      .string()
      .trim()
      .toUpperCase()
      .max(40, VAT_NUMBER_MESSAGE)
      .transform((v) => v.replace(/\s+/g, ""))
      .nullable(),
    vatRateBps: z.number().int().min(1).max(10_000).nullable(),
  })
  .strict()
  .transform((v) =>
    v.vatRegistered
      ? v
      : { ...v, vatNumber: null as string | null, vatRateBps: null as number | null },
  )
  .superRefine((v, ctx) => {
    if (!v.vatRegistered) return;
    if (!v.vatNumber || !/^GB[0-9]{9}([0-9]{3})?$/.test(v.vatNumber)) {
      ctx.addIssue({
        code: "custom",
        path: ["vatNumber"],
        message: VAT_NUMBER_MESSAGE,
      });
    }
    if (v.vatRateBps === null) {
      ctx.addIssue({ code: "custom", path: ["vatRateBps"], message: "Enter the VAT rate." });
    }
  });
export type InvoiceSettingsInput = z.output<typeof INVOICE_SETTINGS_INPUT>;
