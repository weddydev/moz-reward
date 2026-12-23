import "server-only";
import {
  adminInvite,
  adminOwnerAlert,
  adminRemoved,
  adminRoleChanged,
  adminSecondFactorReset,
} from "./templates/admin-team";
import { opsAlert } from "./templates/ops";
import {
  passwordChanged,
  passwordChangedNotice,
  passwordResetLink,
  passwordResetRefused,
} from "./templates/password-reset";
import {
  accountEmailChanged,
  accountPhoneChanged,
  accountRecoveryConfirm,
  accountRecoveryNotice,
  magicLink,
  passkeyChanged,
  staffLockout,
  staffPasswordAdded,
} from "./templates/security";
import {
  applicationReceived,
  applicationRejected,
  dataExportReady,
  deletionConfirmed,
  invoiceIssued,
  planReminder,
  shopActivated,
  shopStatusChanged,
  staffInvite,
} from "./templates/shop";
import { staffSecondFactorNotice, staffSecondFactorReset } from "./templates/staff-second-factor";
import { weeklyOwner } from "./templates/weekly-owner";
import type { EmailTemplateDef } from "./define";
import type { EmailTemplateId } from "./ids";
import type { z } from "zod";

/**
 * Every email the app sends (P2-11, ARCHITECTURE §10 "Email budget"). Each one names its budget kind, so mail
 * outside the budget list can't be defined, and its props schema. Later phases add templates here and must fit
 * the budget (P3-12 added the weekly owner email). Customer loyalty events (request expired, expiry warnings,
 * reversal, programme change, shop closing) and all marketing are in-app (+ push) only: they have no template.
 */
export const EMAIL_TEMPLATES = {
  "magic-link": magicLink,
  "staff-lockout": staffLockout,
  "passkey-changed": passkeyChanged,
  "staff-password-added": staffPasswordAdded,
  "account-recovery-notice": accountRecoveryNotice,
  "account-recovery-confirm": accountRecoveryConfirm,
  "account-email-changed": accountEmailChanged,
  "account-phone-changed": accountPhoneChanged,
  "staff-invite": staffInvite,
  "application-received": applicationReceived,
  "application-rejected": applicationRejected,
  "shop-activated": shopActivated,
  "invoice-issued": invoiceIssued,
  "shop-status-changed": shopStatusChanged,
  "plan-reminder": planReminder,
  "data-export-ready": dataExportReady,
  "deletion-confirmed": deletionConfirmed,
  "ops-alert": opsAlert,
  "admin-invite": adminInvite,
  "admin-second-factor-reset": adminSecondFactorReset,
  "admin-role-changed": adminRoleChanged,
  "admin-removed": adminRemoved,
  "admin-owner-alert": adminOwnerAlert,
  "staff-second-factor-reset": staffSecondFactorReset,
  "staff-second-factor-notice": staffSecondFactorNotice,
  "password-reset-link": passwordResetLink,
  "password-reset-refused": passwordResetRefused,
  "password-changed": passwordChanged,
  "password-changed-notice": passwordChangedNotice,
  "weekly-owner": weeklyOwner,
} as const satisfies Record<EmailTemplateId, EmailTemplateDef>;

export type { EmailTemplateId } from "./ids";
export type EmailProps<T extends EmailTemplateId> = z.input<(typeof EMAIL_TEMPLATES)[T]["props"]>;

export { EMAIL_TEMPLATE_IDS } from "./ids";
