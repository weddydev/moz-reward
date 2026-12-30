"use server";

import { INVOICE_SETTINGS_INPUT, RENEWAL_INPUT } from "@/lib/billing";
import { PLAN_PRICES_INPUT } from "@/lib/plan-prices-input";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { recordRenewal, saveInvoiceSettings } from "@/server/services/billing";
import { savePlanPrices } from "@/server/services/plan-prices";

/**
 * Plans & payments (P2-09): a renewal payment is the admin owner's or finance's (no step-up: it grants no access;
 * audited and rate-limited, DECISIONS 2 Dec "P2-09 design" Q1); the supplier's invoice details are the admin
 * owner's alone (H2; finance reads them on the page). Limits fail closed (money records and legal invoice data).
 */

export const recordRenewalAction = defineAction({
  name: "plans.renewal",
  input: RENEWAL_INPUT,
  authorize: (_input, p) => requireAdminRole(["owner", "finance"], p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => recordRenewal(scope, { ...input, ip }),
});

export const saveInvoiceSettingsAction = defineAction({
  name: "plans.invoice-settings",
  input: INVOICE_SETTINGS_INPUT,
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => saveInvoiceSettings(scope, input, ip),
});

/** The prices outside the UK (IC-5): what `/join` shows and the forms start from. The admin owner's alone. */
export const savePlanPricesAction = defineAction({
  name: "plans.prices",
  input: PLAN_PRICES_INPUT,
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => savePlanPrices(scope, input, ip),
});
