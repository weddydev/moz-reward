import "server-only";
import type { EmailProps, EmailTemplateId } from "./registry";

/**
 * One sample per template (P2-11): the render/snapshot tests and `pnpm email:preview` (every template to
 * Mailpit, the task's Verify) use the same props. Fixed dates; links on the given app URL; obviously fake names.
 */
export function emailSamples(appUrl: string): { [T in EmailTemplateId]: EmailProps<T> } {
  return {
    "magic-link": { url: `${appUrl}/api/auth/magic-link/verify?token=sample-token` },
    "staff-lockout": { reason: "password" },
    "passkey-changed": { change: "added" },
    "staff-password-added": { shopName: "The Copper Kettle" },
    "account-recovery-notice": {
      cancelUrl: `${appUrl}/account/recovery/cancel#t=sample-token`,
      changesAt: "2026-12-05T14:30:00Z",
    },
    "account-recovery-confirm": {
      url: `${appUrl}/account/recovery/confirm#0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.sample-token`,
      expiresAt: "2026-12-05T14:30:00Z",
    },
    "account-email-changed": { to: "old", newEmailMasked: "a***@example.com" },
    "account-phone-changed": { changedOn: "2026-12-14T10:30:00Z" },
    "staff-invite": {
      url: `${appUrl}/staff/invite?token=sample-token`,
      shopName: "The Copper Kettle",
      role: "staff",
      inviterName: "Sam Owner",
    },
    "application-received": {
      firstName: "Priya",
      businessName: "The Copper Kettle",
      plan: "monthly",
    },
    "application-rejected": {
      firstName: "Priya",
      businessName: "The Copper Kettle",
      reason:
        "We couldn't confirm the business address you gave. Please apply again with the address on your Google Business profile.",
    },
    "shop-activated": {
      firstName: "Priya",
      shopName: "The Copper Kettle",
      url: `${appUrl}/staff/invite?token=sample-token`,
      plan: "monthly",
      expiresOn: "2027-01-02",
      shopCode: "COPPER-K",
    },
    "invoice-issued": {
      shopName: "The Copper Kettle Ltd",
      invoiceNumber: "MOZ-000042",
      amountPence: 2999,
      currency: "GBP",
      issuedOn: "2026-12-02",
      url: `${appUrl}/api/shops/0b5e4c1e-5a7d-4f2b-9a51-6c3d2e1f0a9b/invoices/6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c`,
    },
    "shop-status-changed": {
      shopName: "The Copper Kettle",
      status: "closed",
      effectiveOn: "2026-12-02",
      redeemUntil: "2027-01-01",
    },
    "plan-reminder": { shopName: "The Copper Kettle", expiresOn: "2026-12-16", daysBefore: 14 },
    "data-export-ready": {
      url: `${appUrl}/account/data/export/sample`,
      expiresAt: "2026-12-09T10:00:00Z",
    },
    "deletion-confirmed": { completedOn: "2026-12-02" },
    "ops-alert": {
      subject: "[Moz staging] Alert: outbox-stuck (ops)",
      lines: [
        "Alert: outbox-stuck (ops)",
        "Time: 2 Dec 2026, 10:00 UK time",
        "",
        "Detail (ids, hashes and counts only):",
        JSON.stringify({ waiting: 3, oldestSec: 180 }, null, 2),
      ],
    },
    "admin-invite": {
      url: `${appUrl}/staff/invite?token=sample-token`,
      role: "support",
      inviterName: "Sam",
    },
    "admin-second-factor-reset": { url: `${appUrl}/staff/invite?token=sample-token` },
    "admin-role-changed": { role: "finance" },
    "admin-removed": {},
    "admin-owner-alert": { event: "second_factor_reset" },
    "staff-second-factor-reset": {
      url: `${appUrl}/staff/invite?token=sample-token`,
      shopName: "The Copper Kettle",
    },
    "staff-second-factor-notice": { shopName: "The Copper Kettle", firstName: "Sam" },
    "password-reset-link": { url: `${appUrl}/staff/reset-password#sample-token`, minutes: 30 },
    "password-reset-refused": { reason: "no_factor" },
    "password-changed": {},
    "password-changed-notice": { shopName: "The Copper Kettle", firstName: "Sam" },
    "weekly-owner": {
      shopName: "The Copper Kettle",
      weekOf: "2026-11-30",
      visits: 1284,
      gold: 12840,
      redeemed: 37,
      joins: 52,
      repeatPercent: 64,
      claims: 18,
      suggestionsWaiting: 3,
      // A fixed, well-shaped sample (not a real signature), so the snapshots don't change per run.
      unsubscribeToken: `v1.0190a8f0-0000-7000-8000-00000000000a.0190a8f0-0000-7000-8000-00000000000b.1796634000.${"S".repeat(43)}`,
    },
  };
}
