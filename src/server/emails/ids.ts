import "server-only";

/**
 * The registry's template ids (P2-11), free of React so modules imported by web code (notification types) can
 * name a template. registry.ts is typed against this list and a test keeps the two equal.
 */
export const EMAIL_TEMPLATE_IDS = [
  "magic-link",
  "staff-lockout",
  "passkey-changed",
  "staff-password-added",
  "account-recovery-notice",
  "account-recovery-confirm",
  "account-email-changed",
  "account-phone-changed",
  "staff-invite",
  "application-received",
  "application-rejected",
  "shop-activated",
  "invoice-issued",
  "shop-status-changed",
  "plan-reminder",
  "data-export-ready",
  "deletion-confirmed",
  "ops-alert",
  "admin-invite",
  "admin-second-factor-reset",
  "admin-role-changed",
  "admin-removed",
  "admin-owner-alert",
  "staff-second-factor-reset",
  "staff-second-factor-notice",
  "password-reset-link",
  "password-reset-refused",
  "password-changed",
  "password-changed-notice",
  "weekly-owner",
] as const;
export type EmailTemplateId = (typeof EMAIL_TEMPLATE_IDS)[number];
