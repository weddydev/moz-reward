import "server-only";
import {
  addMonthsClamped,
  formatDay,
  INVOICE_SETTINGS_INPUT,
  invoiceNumber,
  type InvoiceSettingsInput,
  paidOnProblem,
  planDescription,
  RENEWAL_INPUT,
  type RenewalInput,
  shownCurrencyProblem,
  vatSplit,
} from "@/lib/billing";
import { newId } from "@/lib/id";
import { type Currency, currencyOf, formatMoney } from "@/lib/money";
import type { PlanPrices } from "@/lib/plan-prices";
import { londonDate } from "@/lib/time";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import type { InvoiceCustomer, InvoiceSupplier, PlanType } from "@/server/db/schema";
import { AppError, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  insertPayment,
  listPlans,
  type PlanListItem,
  readRenewalByRequest,
  readShopForBilling,
  renewMonthlyPlan,
} from "@/server/repos/billing";
import {
  insertInvoice,
  type InvoiceListItem,
  type InvoiceSettings,
  listInvoices,
  readInvoiceSettings,
  saveInvoiceSettings as saveInvoiceSettingsRow,
  takeInvoiceSeq,
  invoicePdfJob,
} from "@/server/repos/invoices";
import { readPlanPrices } from "@/server/repos/plan-prices";
import { audit } from "./audit";
import type { z } from "zod";

/**
 * Plans & payments (P2-09, PRODUCT §15–16; design docs/phases/P2-09-design.md as amended by DECISIONS 2 Dec
 * "P2-09 design"). Admin owner/finance record payments and read plans and invoices; only the admin owner edits the
 * supplier's invoice details (H2). Renewals need no step-up (Q1: they grant no access; audited, rate-limited by the
 * action). Every invoice is issued through `issueInvoice`: the counter is taken right before the insert, the last
 * lock of the transaction (activation and renewal take their locks in the same order), so a rollback gives the
 * number back and concurrent issuers queue on one row.
 */

export const BILLING_MESSAGES = {
  settingsMissing: "Set the invoice details first.",
  lifetime: "A lifetime plan has no renewals.",
  noPlan: "This shop has no plan to renew.",
  closed: "This shop is closed. Its plan can't be renewed.",
  noBillingEmail: "This shop has no owner or application email to send the invoice to.",
  renewalRecorded: (amount: string, paidOn: string, until: string, invoice: string) =>
    `This renewal was already recorded, with other details: ${amount} paid on ${formatDay(paidOn)}, plan until ${formatDay(until)}, invoice ${invoice}. Your changes were not saved. Close this window and check the invoice first.`,
} as const;

const FINANCE: readonly AdminRole[] = ["owner", "finance"];

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

// ── Invoice settings (H2) ──────────────────────────────────────────────────────────────────────────────────────

/** The saved settings if they are complete and valid today (the CHECKs may be stricter in future), else null. */
function usableSettings(row: InvoiceSettings | null): InvoiceSettingsInput | null {
  if (!row) return null;
  const parsed = INVOICE_SETTINGS_INPUT.safeParse({
    supplierName: row.supplierName,
    supplierAddress: row.supplierAddress,
    companyNumber: row.companyNumber,
    vatRegistered: row.vatRegistered,
    vatNumber: row.vatNumber,
    vatRateBps: row.vatRateBps,
  });
  return parsed.success ? parsed.data : null;
}

/** The invoice details an issue snapshots; missing or invalid → VALIDATION "Set the invoice details first." */
export async function readSettingsOrThrow(
  scope: AdminScope,
  tx: Transaction,
): Promise<InvoiceSettingsInput> {
  const settings = usableSettings(await readInvoiceSettings(scope, tx));
  if (!settings) throw new AppError("VALIDATION", BILLING_MESSAGES.settingsMissing);
  return settings;
}

/** The Invoice details card (owner edits, finance reads). Null = never set. */
export async function readInvoiceSettingsFor(
  scope: AdminScope,
): Promise<(InvoiceSettings & { updatedAt: Date }) | null> {
  requireRole(scope, FINANCE);
  return readInvoiceSettings(scope);
}

/** Whether invoices can be issued now (activation's checklist; owner/finance). */
export async function invoiceSettingsReady(scope: AdminScope): Promise<boolean> {
  requireRole(scope, FINANCE);
  return usableSettings(await readInvoiceSettings(scope)) !== null;
}

// admin-scope: an audited write of the global invoice settings row (admin owner), not a shop read.
export async function saveInvoiceSettings(
  scope: AdminScope,
  raw: unknown,
  ip: string,
): Promise<{ saved: true }> {
  requireRole(scope, ["owner"]);
  const parsed = INVOICE_SETTINGS_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const next = parsed.data;
  await transaction(scope, async (tx) => {
    const before = await readInvoiceSettings(scope, tx);
    await saveInvoiceSettingsRow(scope, tx, next);
    const changed = before
      ? (Object.keys(next) as (keyof InvoiceSettings)[]).filter((k) => before[k] !== next[k])
      : Object.keys(next);
    // Field names and the VAT facts only; the values are on the row (and on every invoice snapshot).
    await audit(tx, {
      actor: scope,
      action: "invoice_settings.save",
      entity: "invoice_settings",
      entityId: null,
      meta: {
        first: before === null,
        changed,
        vatRegistered: next.vatRegistered,
        vatRateBps: next.vatRateBps,
      },
      ip,
    });
  });
  return { saved: true };
}

// ── Issuing ────────────────────────────────────────────────────────────────────────────────────────────────────

export type IssuedInvoice = {
  id: string;
  number: string;
  seq: number;
  currency: Currency;
  totalPence: number;
  vatPence: number | null;
};

/**
 * Issues one invoice inside the caller's transaction: snapshots the supplier and customer, splits VAT only when
 * registered and only in pounds (IC-5: no UK VAT and no VAT number of ours abroad), then takes the counter (the last lock) and inserts the row. The caller writes the outbox and audit.
 */
export async function issueInvoice(
  scope: AdminScope,
  tx: Transaction,
  v: {
    shopId: string;
    paymentId: string;
    supplyDate: string;
    description: string;
    /** The payment's: the currency of the shop's country. */
    currency: Currency;
    totalPence: number;
    settings: InvoiceSettingsInput;
    customer: InvoiceCustomer;
    billingEmail: string;
  },
): Promise<IssuedInvoice> {
  const { settings } = v;
  const vat =
    v.currency === "GBP" && settings.vatRegistered && settings.vatRateBps !== null
      ? { ...vatSplit(v.totalPence, settings.vatRateBps), rateBps: settings.vatRateBps }
      : null;
  const supplier: InvoiceSupplier = {
    name: settings.supplierName,
    address: settings.supplierAddress,
    companyNumber: settings.companyNumber,
    ...(vat && settings.vatNumber ? { vatNumber: settings.vatNumber } : {}),
  };
  const id = newId();
  const seq = await takeInvoiceSeq(scope, tx);
  const number = invoiceNumber(seq);
  await insertInvoice(scope, tx, {
    id,
    number,
    seq,
    shopId: v.shopId,
    paymentId: v.paymentId,
    supplyDate: v.supplyDate,
    description: v.description,
    currency: v.currency,
    totalPence: v.totalPence,
    netPence: vat ? vat.netPence : v.totalPence,
    vatPence: vat ? vat.vatPence : null,
    vatRateBps: vat ? vat.rateBps : null,
    supplier,
    customer: v.customer,
    billingEmail: v.billingEmail.toLowerCase(),
  });
  return {
    id,
    number,
    seq,
    currency: v.currency,
    totalPence: v.totalPence,
    vatPence: vat ? vat.vatPence : null,
  };
}

// ── Renewal ────────────────────────────────────────────────────────────────────────────────────────────────────

export type RenewalResult = {
  periodStart: string;
  /** Null when this answers a re-sent request (CR-H1): the first attempt recorded it. */
  previousExpiry: string | null;
  expiresOn: string;
  paymentId: string;
  invoiceId: string;
  invoiceNumber: string;
};

/**
 * Records a renewal payment for a monthly plan: the plan's expiry moves `months` on from the later of today and
 * the old expiry (M3, computed in SQL under the plan's row lock), then the payment, then the invoice (counter
 * last), its PDF job and the audit rows, in one transaction.
 */
// admin-scope: an audited renewal of one named shop's plan (owner/finance), not a cross-shop listing.
export async function recordRenewal(
  scope: AdminScope,
  raw: RenewalInput & { ip: string },
  now: Date = new Date(),
): Promise<RenewalResult> {
  requireRole(scope, FINANCE);
  const { ip, ...rest } = raw;
  const parsed = RENEWAL_INPUT.safeParse(rest);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;
  const paidProblem = paidOnProblem(input.payment.paidOn, londonDate(now));
  if (paidProblem) throw new AppError("VALIDATION", paidProblem, { paidOn: [paidProblem] });

  // CR-H1: a retry or double submit of the same dialog answers with the renewal already recorded.
  const earlier = await renewalAlreadyRecorded(scope, input);
  if (earlier) return earlier;
  try {
    return await renewInTransaction(scope, input, ip);
  } catch (err) {
    // A concurrent twin committed first: its payment holds the request id, ours rolled back (extension included).
    const { code, constraint } = pgError(err);
    if (code === PG.UNIQUE_VIOLATION && constraint === "payments_request_id_key") {
      const twin = await renewalAlreadyRecorded(scope, input);
      if (twin) return twin;
    }
    throw err;
  }
}

type ParsedRenewal = z.output<typeof RENEWAL_INPUT>;

async function renewalAlreadyRecorded(
  scope: AdminScope,
  input: ParsedRenewal,
): Promise<RenewalResult | null> {
  const done = await readRenewalByRequest(scope, input.requestId);
  if (!done) return null;
  // Never answer a request for one shop with another shop's renewal.
  if (done.shopId !== input.shopId) throw new AppError("CONFLICT");
  // A retry with corrected figures (the first answer was lost) must not read as if the correction was recorded.
  const same =
    done.amountPence === input.payment.amountPence &&
    done.currency === input.payment.shownCurrency &&
    done.periodEnd === addMonthsClamped(done.periodStart, input.months) &&
    done.method === input.payment.method &&
    done.reference === input.payment.reference &&
    done.paidOn === input.payment.paidOn;
  if (!same) {
    throw new AppError(
      "CONFLICT",
      BILLING_MESSAGES.renewalRecorded(
        formatMoney(done.amountPence, done.currency),
        done.paidOn,
        done.periodEnd,
        done.invoiceNumber,
      ),
    );
  }
  return {
    periodStart: done.periodStart,
    previousExpiry: null,
    expiresOn: done.periodEnd,
    paymentId: done.paymentId,
    invoiceId: done.invoiceId,
    invoiceNumber: done.invoiceNumber,
  };
}

// admin-scope: recordRenewal's one transaction for one named shop's plan (owner/finance), not a listing.
async function renewInTransaction(
  scope: AdminScope,
  input: ParsedRenewal,
  ip: string,
): Promise<RenewalResult> {
  return transaction(scope, async (tx) => {
    const settings = await readSettingsOrThrow(scope, tx);
    const shop = await readShopForBilling(scope, tx, input.shopId);
    if (!shop) throw new AppError("NOT_FOUND");
    if (shop.status === "closed") throw new AppError("VALIDATION", BILLING_MESSAGES.closed);
    if (shop.planType === "lifetime") throw new AppError("VALIDATION", BILLING_MESSAGES.lifetime);
    const currency = currencyOf(shop.country);
    const shownProblem = shownCurrencyProblem(input.payment.shownCurrency, currency);
    if (shownProblem) throw new AppError("VALIDATION", shownProblem);
    const billingEmail = shop.ownerEmail ?? shop.applicationEmail;
    if (!billingEmail) throw new AppError("VALIDATION", BILLING_MESSAGES.noBillingEmail);

    const renewed = await renewMonthlyPlan(scope, tx, {
      shopId: input.shopId,
      months: input.months,
    });
    if (!renewed) throw new AppError("VALIDATION", BILLING_MESSAGES.noPlan);

    const paymentId = newId();
    await insertPayment(scope, tx, {
      id: paymentId,
      shopId: input.shopId,
      kind: "renewal",
      amountPence: input.payment.amountPence,
      currency,
      method: input.payment.method,
      reference: input.payment.reference,
      paidOn: input.payment.paidOn,
      periodStart: renewed.periodStart,
      periodEnd: renewed.expiresOn,
      requestId: input.requestId,
    });

    const invoice = await issueInvoice(scope, tx, {
      shopId: input.shopId,
      paymentId,
      supplyDate: input.payment.paidOn,
      description: planDescription("monthly", renewed.periodStart, renewed.expiresOn),
      currency,
      totalPence: input.payment.amountPence,
      settings,
      customer: {
        legalName: shop.legalName,
        address: shop.address,
        ...(shop.country !== "GB" && shop.taxNumber ? { taxNumber: shop.taxNumber } : {}),
      },
      billingEmail,
    });
    await writeOutbox(scope, tx, "pdf", invoicePdfJob(invoice.currency), { invoiceId: invoice.id });
    // P2-10: store the state the new expiry gives (grace/restricted → active) now, not at tomorrow's 07:00 run;
    // every check already reads the effective state, so this keeps the stored one (admin lists) in step.
    await writeOutbox(scope, tx, "scheduled", "plan-state-shop", { shopId: input.shopId });

    await audit(tx, {
      actor: scope,
      action: "plan.renew",
      entity: "plan",
      entityId: input.shopId,
      meta: {
        months: input.months,
        previousExpiry: renewed.previousExpiry,
        periodStart: renewed.periodStart,
        expiresOn: renewed.expiresOn,
      },
      ip,
    });
    await audit(tx, {
      actor: scope,
      action: "payment.record",
      entity: "payment",
      entityId: paymentId,
      meta: {
        shopId: input.shopId,
        kind: "renewal",
        amountPence: input.payment.amountPence,
        currency,
        method: input.payment.method,
        paidOn: input.payment.paidOn,
      },
      ip,
    });
    await audit(tx, {
      actor: scope,
      action: "invoice.issue",
      entity: "invoice",
      entityId: invoice.id,
      meta: {
        shopId: input.shopId,
        number: invoice.number,
        currency: invoice.currency,
        totalPence: invoice.totalPence,
        vatPence: invoice.vatPence,
      },
      ip,
    });

    return {
      ...renewed,
      paymentId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
    };
  });
}

// ── Plans & payments page ──────────────────────────────────────────────────────────────────────────────────────

export const PLANS_PAGE_SIZE = 50;

export type PlansPage = {
  plans: PlanListItem[];
  invoices: InvoiceListItem[];
  settings: (InvoiceSettings & { updatedAt: Date }) | null;
  prices: PlanPrices;
  hasMore: boolean;
};

/** Plans (soonest expiry first) and the latest invoices, in one audited read (owner/finance). */
export async function readPlansPage(
  scope: AdminScope,
  q: { type: PlanType | null; page: number },
): Promise<PlansPage> {
  requireRole(scope, FINANCE);
  const page = Math.max(0, Math.floor(q.page));
  return adminRead(
    scope,
    { entity: "plan", reason: `plans.list:${q.type ?? "all"}:${String(page)}` },
    async (tx) => {
      const rows = await listPlans(scope, tx, {
        type: q.type,
        limit: PLANS_PAGE_SIZE + 1,
        offset: page * PLANS_PAGE_SIZE,
      });
      const invoices = await listInvoices(scope, tx, {
        shopId: null,
        limit: PLANS_PAGE_SIZE,
        offset: 0,
      });
      const settings = await readInvoiceSettings(scope, tx);
      const prices = await readPlanPrices(scope, tx);
      return {
        plans: rows.slice(0, PLANS_PAGE_SIZE),
        invoices,
        settings,
        prices,
        hasMore: rows.length > PLANS_PAGE_SIZE,
      };
    },
  );
}

/** One shop's invoices, newest first (the shop row on Plans & payments), in an audited read. */
export async function readShopInvoices(
  scope: AdminScope,
  shopId: string,
): Promise<InvoiceListItem[]> {
  requireRole(scope, FINANCE);
  return adminRead(scope, { entity: "invoice", entityId: shopId, reason: "invoices.shop" }, (tx) =>
    listInvoices(scope, tx, { shopId, limit: 100, offset: 0 }),
  );
}
