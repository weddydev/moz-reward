"use server";

import { INVOICE_SETTINGS_INPUT, RENEWAL_INPUT } from "@/lib/billing";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { recordRenewal, saveInvoiceSettings } from "@/server/services/billing";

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
