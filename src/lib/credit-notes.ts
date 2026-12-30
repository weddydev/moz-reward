import { z } from "zod";
import { AMOUNT_INPUT, AMOUNT_PENCE, amountMax, SHOWN_CURRENCY, vatSplit } from "./billing";
import { type Currency, formatMoney } from "./money";

/**
 * Credit notes (P2-12 step E, C-133; plan docs/phases/P2-12-plan.md §5): pure rules shared by the service, the
 * dialog and the PDF. An issued invoice never changes; a credit note against it corrects a wrong amount or customer.
 * The database (0062) holds every rule here again: the number's shape, the reason's length, the VAT split's sum and
 * the cap on what an invoice's credit notes may add up to.
 */

export const CREDIT_NOTE_REASON = { min: 10, max: 500 } as const;

export const CREDIT_NOTE_MESSAGES = {
  fullyCredited: "This invoice is already fully credited.",
  reasonShort: `Give a reason of at least ${CREDIT_NOTE_REASON.min} characters.`,
  reasonLong: `Keep the reason under ${CREDIT_NOTE_REASON.max} characters.`,
  amount: (currency: Currency = "GBP"): string =>
    `Enter an amount between ${formatMoney(AMOUNT_PENCE.min, currency)} and the invoice's total.`,
  stepUp: "Confirm with your authenticator code first.",
} as const;

/** `CN-2026-00001`: the UK year of issue, then that year's gap-free sequence (5 digits, more when needed). */
export function creditNoteNumber(year: number, seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1)
    throw new Error(`creditNoteNumber: bad sequence ${String(seq)}`);
  if (!Number.isInteger(year) || year < 2026 || year > 9999)
    throw new Error(`creditNoteNumber: bad year ${String(year)}`);
  return `CN-${String(year)}-${String(seq).padStart(5, "0")}`;
}

/** Characters as the database counts them (code points), so a reason the app accepts the CHECK accepts too. */
export const codePoints = (s: string): number => Array.from(s).length;

/** Why the reason can't be used, or null. */
export function creditReasonProblem(reason: string): string | null {
  const n = codePoints(reason.trim());
  if (n < CREDIT_NOTE_REASON.min) return CREDIT_NOTE_MESSAGES.reasonShort;
  if (n > CREDIT_NOTE_REASON.max) return CREDIT_NOTE_MESSAGES.reasonLong;
  return null;
}

/** Why `amountPence` can't be credited when `leftPence` is left on the invoice, or null. */
export function overCreditProblem(
  amountPence: number,
  leftPence: number,
  currency: Currency = "GBP",
): string | null {
  if (leftPence <= 0) return CREDIT_NOTE_MESSAGES.fullyCredited;
  if (amountPence > leftPence)
    return `That is more than is left to credit on this invoice (${formatMoney(leftPence, currency)}).`;
  return null;
}

/** What can still be credited on an invoice (never below zero). */
export const creditLeft = (invoiceTotalPence: number, creditedPence: number): number =>
  Math.max(0, invoiceTotalPence - creditedPence);

/**
 * The credit's net and VAT: an invoice issued with VAT is credited at its own rate (the same split as the invoice);
 * one issued without VAT is credited without a VAT line.
 */
export function creditSplit(
  totalPence: number,
  vatRateBps: number | null,
): { netPence: number; vatPence: number | null; vatRateBps: number | null } {
  if (vatRateBps === null) return { netPence: totalPence, vatPence: null, vatRateBps: null };
  const { netPence, vatPence } = vatSplit(totalPence, vatRateBps);
  return { netPence, vatPence, vatRateBps };
}

export const CREDIT_NOTE_INPUT = z
  .object({
    invoiceId: z.uuid().transform((id) => id.toLowerCase()),
    /** Minor units of the invoice's currency. */
    amountPence: AMOUNT_INPUT,
    shownCurrency: SHOWN_CURRENCY,
    reason: z
      .string()
      .max(CREDIT_NOTE_REASON.max * 4)
      .transform((r) => r.trim())
      .superRefine((r, ctx) => {
        const problem = creditReasonProblem(r);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
      }),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.amountPence > amountMax(v.shownCurrency)) {
      ctx.addIssue({
        code: "custom",
        path: ["amountPence"],
        message: CREDIT_NOTE_MESSAGES.amount(v.shownCurrency),
      });
    }
  });
export type CreditNoteInput = z.input<typeof CREDIT_NOTE_INPUT>;
