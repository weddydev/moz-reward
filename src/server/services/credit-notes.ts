import "server-only";
import { shownCurrencyProblem } from "@/lib/billing";
import {
  CREDIT_NOTE_INPUT,
  CREDIT_NOTE_MESSAGES,
  creditLeft,
  creditNoteNumber,
  creditSplit,
  overCreditProblem,
} from "@/lib/credit-notes";
import { newId } from "@/lib/id";
import type { Currency } from "@/lib/money";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { InvoiceSupplier } from "@/server/db/schema";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type CreditNoteListItem,
  insertCreditNote,
  listCreditNotes,
  lockInvoiceCredits,
  readInvoiceForCredit,
  takeCreditNoteSeq,
  creditNotePdfJob,
} from "@/server/repos/credit-notes";
import { audit } from "./audit";
import { readSettingsOrThrow } from "./billing";

/**
 * Credit notes (P2-12 step E, C-133; plan docs/phases/P2-12-plan.md §5). An admin owner/finance corrects an issued
 * invoice (which never changes) with a credit note against it, after a fresh TOTP step-up bound to that invoice
 * [15]. One transaction: the invoice's advisory lock (issuers of one invoice queue), the cap (credit notes never add
 * up to more than the invoice), the year's counter (the last lock, as invoices), the row, its PDF job, the audit
 * row, and last the step-up grant (a refused issue keeps it). Migration 0062 checks every rule again.
 */

export const CREDIT_NOTE_ISSUERS: readonly AdminRole[] = ["owner", "finance"];

function requireIssuer(scope: AdminScope): void {
  if (!CREDIT_NOTE_ISSUERS.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const field = (name: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [name]: [message] });

export type IssuedCreditNote = {
  id: string;
  number: string;
  issuedOn: string;
  /** The invoice's currency. */
  currency: Currency;
  totalPence: number;
  leftPence: number;
};

// admin-scope: an audited credit note against one named invoice (owner/finance), not a cross-shop listing.
export async function issueCreditNote(
  scope: AdminScope,
  raw: unknown,
  ctx: { sessionId: string; ip: string },
): Promise<IssuedCreditNote> {
  requireIssuer(scope);
  const parsed = CREDIT_NOTE_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;

  return transaction(scope, async (tx) => {
    const settings = await readSettingsOrThrow(scope, tx);
    await lockInvoiceCredits(scope, tx, input.invoiceId);
    const invoice = await readInvoiceForCredit(scope, tx, input.invoiceId);
    if (!invoice) throw new AppError("NOT_FOUND");
    const { currency } = invoice;
    const shownProblem = shownCurrencyProblem(input.shownCurrency, currency);
    if (shownProblem) throw new AppError("VALIDATION", shownProblem);
    const left = creditLeft(invoice.totalPence, invoice.creditedPence);
    const problem = overCreditProblem(input.amountPence, left, currency);
    if (problem) throw field("amountPence", problem);

    const split = creditSplit(input.amountPence, invoice.vatRateBps);
    // Today's supplier details; the VAT number only from a VAT invoice's own snapshot (0062 checks both).
    const supplier: InvoiceSupplier = {
      name: settings.supplierName,
      address: settings.supplierAddress,
      companyNumber: settings.companyNumber,
      ...(invoice.supplier.vatNumber ? { vatNumber: invoice.supplier.vatNumber } : {}),
    };
    const id = newId();
    const { year, seq } = await takeCreditNoteSeq(scope, tx);
    const number = creditNoteNumber(year, seq);
    const issuedOn = await insertCreditNote(scope, tx, {
      id,
      number,
      year,
      seq,
      invoiceId: invoice.id,
      shopId: invoice.shopId,
      totalPence: input.amountPence,
      netPence: split.netPence,
      vatPence: split.vatPence,
      vatRateBps: split.vatRateBps,
      reason: input.reason,
      supplier,
      customer: invoice.customer,
      issuedBy: scope.userId,
    });
    await writeOutbox(scope, tx, "pdf", creditNotePdfJob(invoice.currency), { creditNoteId: id });
    // The reason stays on the row (a legal record), not in the audit trail.
    await audit(tx, {
      actor: scope,
      action: "credit_note.issue",
      entity: "credit_note",
      entityId: id,
      meta: {
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
        shopId: invoice.shopId,
        number,
        currency,
        totalPence: input.amountPence,
        vatPence: split.vatPence,
      },
      ip: ctx.ip,
    });
    const granted = await consumeStepUp({
      sessionId: ctx.sessionId,
      userId: scope.userId,
      invoiceId: invoice.id,
      purpose: "credit-note",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", CREDIT_NOTE_MESSAGES.stepUp);
    return {
      id,
      number,
      issuedOn,
      currency,
      totalPence: input.amountPence,
      leftPence: left - input.amountPence,
    };
  });
}

export const CREDIT_NOTES_PAGE_SIZE = 50;

/** The newest credit notes (Plans & payments), in one audited read (owner/finance). */
export async function readCreditNotesPage(scope: AdminScope): Promise<CreditNoteListItem[]> {
  requireIssuer(scope);
  return adminRead(scope, { entity: "credit_note", reason: "credit_notes.list" }, (tx) =>
    listCreditNotes(scope, tx, { invoiceId: null, limit: CREDIT_NOTES_PAGE_SIZE }),
  );
}
