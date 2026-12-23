import "server-only";
import { normaliseMemberId } from "@/lib/codes";
import type { CountryCode } from "@/lib/countries";
import { maskEmail } from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import { ADMIN_CODE_HINT, DEMO_MOBILE_ONLY, type MobileRefusal } from "@/lib/mobile-copy";
import { isBreakGlassUser } from "@/server/auth/privileged";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import {
  approveRecovery,
  cancelRecovery,
  openRecovery,
  type RecoveryApproveOutcome,
  type RecoveryOpenOutcome,
} from "@/server/repos/account-recoveries";
import { emailKey } from "@/server/security/email-key";
import { phoneBlindIndex } from "@/server/security/field-keys";
import { limitOrThrow } from "@/server/security/rate-limit";
import { ADMIN_CUSTOMER_MESSAGES, CUSTOMER_ACTORS } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";
import { parseMobile } from "@/server/services/phone";

/*
 * Account recovery (P2-13 step D, PRODUCT §16, §19 "lost access"; plan docs/phases/P2-13-plan.md §4). A customer
 * who lost their Google/email access proves member ID + phone + last shop visited to support; one admin opens the
 * request (a confirm link goes to the new address), a second, different admin approves it after a TOTP step-up
 * bound to the request, then the 72 h hold runs with a cancel link to the old address and a Cancel button in Me;
 * the worker completes it (src/server/jobs/account-recovery-job.ts). Each decision is the definer's (0073); this
 * layer validates, rate-limits, audits and queues the mail. Audit rows never carry an address or the proofs.
 */

/** Opening attempts per admin (plan §4): fails closed; a refusal is audited. */
export const RECOVERY_OPEN_LIMIT = { max: 10, windowSec: 3_600 } as const;

export const RECOVERY_MESSAGES = {
  /** One answer for every failed proof (member ID, phone or last shop): it says nothing about which. */
  mismatch: "Those details don't match a member.",
  privileged:
    "Shop team and admin accounts can't be recovered here. If they lost their two-step, an admin owner can reset it: on the shop's page for a shop team, on the Team page for an admin.",
  blocked: "This account is blocked. Unblock it before moving it to a new email address.",
  erased: ADMIN_CUSTOMER_MESSAGES.erased,
  erasurePending: "This account has a deletion request open, so it can't be moved.",
  sameEmail: "That's already the account's email address.",
  emailTaken: "That email address can't be used: it belongs to another account or request.",
  alreadyOpen: "This account already has a recovery in progress.",
  missing: "That recovery request couldn't be found.",
  notOpen: "This request isn't waiting for approval any more.",
  sameAdmin: "A different admin must approve this request.",
  breakGlass:
    "The break-glass account can't open or approve a recovery: two different admins must, each signed in as themselves.",
  unconfirmed: "The new email address hasn't been confirmed yet.",
  openerGone:
    "The admin who opened this request is no longer on the team. Cancel it and open a new one.",
  adminTooNew: "Both admins need to have been on the team for at least 7 days.",
  invited:
    "An admin who invited you, or whom you invited, in the last 30 days can't be the second approver.",
  stepUp: "Confirm it's you with your authenticator app, then approve again.",
  finished: "This request has already finished.",
  memberId: "Enter the 6-character member ID.",
  phone: "Enter a UK mobile number.",
  email: "Enter a valid email address.",
  shop: "Choose the shop they visited last.",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254;

function requireRole(scope: AdminScope): void {
  if (!CUSTOMER_ACTORS.includes(scope.role)) throw new AppError("FORBIDDEN");
}

/**
 * P5-07 step E2 (E review LOW-7, decision 9): the two-person rule means two people. The break-glass login is shared
 * by the developers, so it may neither open nor approve a recovery (it can still invite a real second admin).
 */
async function refuseBreakGlass(scope: AdminScope): Promise<void> {
  if (await isBreakGlassUser(scope.userId)) {
    throw new AppError("FORBIDDEN", RECOVERY_MESSAGES.breakGlass);
  }
}

type Refusal = Exclude<RecoveryOpenOutcome, "opened"> | Exclude<RecoveryApproveOutcome, "approved">;

const REFUSALS: Record<
  Refusal,
  { code: "VALIDATION" | "CONFLICT" | "NOT_FOUND"; message: string }
> = {
  mismatch: { code: "VALIDATION", message: RECOVERY_MESSAGES.mismatch },
  privileged: { code: "CONFLICT", message: RECOVERY_MESSAGES.privileged },
  blocked: { code: "CONFLICT", message: RECOVERY_MESSAGES.blocked },
  erased: { code: "CONFLICT", message: RECOVERY_MESSAGES.erased },
  erasure_pending: { code: "CONFLICT", message: RECOVERY_MESSAGES.erasurePending },
  same_email: { code: "CONFLICT", message: RECOVERY_MESSAGES.sameEmail },
  email_taken: { code: "CONFLICT", message: RECOVERY_MESSAGES.emailTaken },
  already_open: { code: "CONFLICT", message: RECOVERY_MESSAGES.alreadyOpen },
  missing: { code: "NOT_FOUND", message: RECOVERY_MESSAGES.missing },
  not_open: { code: "CONFLICT", message: RECOVERY_MESSAGES.notOpen },
  same_admin: { code: "CONFLICT", message: RECOVERY_MESSAGES.sameAdmin },
  unconfirmed: { code: "CONFLICT", message: RECOVERY_MESSAGES.unconfirmed },
  opener_gone: { code: "CONFLICT", message: RECOVERY_MESSAGES.openerGone },
  admin_too_new: { code: "CONFLICT", message: RECOVERY_MESSAGES.adminTooNew },
  invited: { code: "CONFLICT", message: RECOVERY_MESSAGES.invited },
};

function refusal(outcome: Refusal): AppError {
  const r = REFUSALS[outcome];
  return new AppError(r.code, r.message);
}

export type OpenRecoveryInput = {
  memberId: string;
  phone: string;
  /** The shop the customer says they visited last (picked from the shop search). */
  shopId: string;
  newEmail: string;
  ip: string;
  /** DI-02: the countries whose mobiles this request may use; the action reads the switch (demo mode). */
  phoneCountries: readonly CountryCode[];
};

/** Why the typed number can't be a proof at all; with the UK the only country, today's words. */
function phoneProblem(reason: MobileRefusal, allowed: readonly CountryCode[]): string {
  if (!allowed.some((c) => c !== "GB")) return RECOVERY_MESSAGES.phone;
  return reason === "country-code" ? ADMIN_CODE_HINT : DEMO_MOBILE_ONLY;
}

type CleanOpen = { memberId: string; phoneHash: string; shopId: string; newEmail: string };

/** Field errors for what can't be a proof at all (the proofs themselves are checked by the definer). */
function cleanOpenInput(input: OpenRecoveryInput): CleanOpen {
  const errors: Record<string, string[]> = {};
  const memberId = normaliseMemberId(input.memberId);
  if (!memberId) errors.memberId = [RECOVERY_MESSAGES.memberId];
  const phone = parseMobile(input.phone, {
    defaultCountry: "GB",
    allowed: input.phoneCountries,
  });
  if (!phone.ok) errors.phone = [phoneProblem(phone.reason, input.phoneCountries)];
  const newEmail = input.newEmail.trim().toLowerCase();
  if (!EMAIL.test(newEmail) || newEmail.length > MAX_EMAIL)
    errors.newEmail = [RECOVERY_MESSAGES.email];
  if (!UUID.test(input.shopId)) errors.shopId = [RECOVERY_MESSAGES.shop];
  const first = Object.values(errors)[0]?.[0];
  if (first || !memberId || !phone.ok) throw new AppError("VALIDATION", first, errors);
  return {
    memberId,
    phoneHash: phoneBlindIndex(phone.e164),
    shopId: input.shopId.toLowerCase(),
    newEmail,
  };
}

/**
 * An admin owner or support opens a recovery after the customer's three proofs (plan §4 "Open"). Every failed
 * proof gets the same message and an audit row with no personal data; 10 attempts an hour per admin (fail closed).
 * On success the new address gets its confirm link (`email:account-recovery-confirm`).
 */
// admin-scope: an audited action on the one account the proofs name
export async function openAccountRecovery(
  scope: AdminScope,
  input: OpenRecoveryInput,
): Promise<{ recoveryId: string; userId: string }> {
  requireRole(scope);
  await refuseBreakGlass(scope);
  const clean = cleanOpenInput(input);
  try {
    await limitOrThrow({
      key: `admin:recovery-open:${scope.userId}`,
      ...RECOVERY_OPEN_LIMIT,
      onError: "closed",
    });
  } catch (err) {
    await transaction(scope, (tx) =>
      audit(tx, {
        actor: scope,
        action: "customer.recovery_refused",
        entity: "user",
        entityId: null,
        meta: { reason: "rate_limited" },
        ip: input.ip,
      }),
    );
    throw err;
  }
  const recoveryId = newId();
  const result = await transaction(scope, async (tx) => {
    const opened = await openRecovery(scope, tx, {
      id: recoveryId,
      ...clean,
      newEmailKey: emailKey(clean.newEmail),
      newEmailMasked: maskEmail(clean.newEmail),
    });
    if (opened.outcome !== "opened" || !opened.userId) {
      // Committed with the refusal: a failed proof names nobody (the account stays unknown to the log).
      await audit(tx, {
        actor: scope,
        action: "customer.recovery_refused",
        entity: "user",
        entityId: opened.outcome === "mismatch" ? null : opened.userId,
        meta: { reason: opened.outcome === "mismatch" ? "proof" : opened.outcome },
        ip: input.ip,
      });
      return { refused: opened.outcome === "opened" ? "mismatch" : opened.outcome } as const;
    }
    await writeOutbox(scope, tx, "email", "account-recovery-confirm", { recoveryId });
    await audit(tx, {
      actor: scope,
      action: "customer.recovery_open",
      entity: "user",
      entityId: opened.userId,
      meta: { recoveryId },
      ip: input.ip,
    });
    return { userId: opened.userId } as const;
  });
  if ("refused" in result) throw refusal(result.refused);
  return { recoveryId, userId: result.userId };
}

/**
 * The second admin approves (plan §4 "Approve" [7]): a different admin owner/support, both on the team for 7+
 * days and not invited by one another in the last 30, after a TOTP step-up bound to this request. The hold starts
 * (72 h); the old address gets the notice with its cancel link, the customer an in-app notice, the admin owners
 * an alert. The step-up grant is used last, so a refusal keeps it.
 */
// admin-scope: an audited action on the one request named
export async function approveAccountRecovery(
  scope: AdminScope,
  input: { recoveryId: string; sessionId: string; ip: string },
): Promise<{ holdUntil: Date }> {
  requireRole(scope);
  await refuseBreakGlass(scope);
  if (!UUID.test(input.recoveryId)) throw refusal("missing");
  const result = await transaction(scope, async (tx) => {
    const approved = await approveRecovery(scope, tx, input.recoveryId);
    if (approved.outcome !== "approved" || !approved.holdUntil) {
      if (approved.outcome !== "missing") {
        await audit(tx, {
          actor: scope,
          action: "customer.recovery_approve_refused",
          entity: "user",
          entityId: approved.userId,
          meta: { recoveryId: input.recoveryId, reason: approved.outcome },
          ip: input.ip,
        });
      }
      return { refused: approved.outcome === "approved" ? "missing" : approved.outcome } as const;
    }
    await writeOutbox(scope, tx, "email", "account-recovery-notice", {
      recoveryId: input.recoveryId,
    });
    await writeOutbox(scope, tx, "notifications", "account-recovery-approved", {
      recoveryId: input.recoveryId,
    });
    await audit(tx, {
      actor: scope,
      action: "customer.recovery_approve",
      entity: "user",
      entityId: approved.userId,
      meta: { recoveryId: input.recoveryId, holdUntil: approved.holdUntil.toISOString() },
      ip: input.ip,
    });
    const granted = await consumeStepUp({
      sessionId: input.sessionId,
      userId: scope.userId,
      recoveryId: input.recoveryId,
      purpose: "customer-recovery",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", RECOVERY_MESSAGES.stepUp);
    return { holdUntil: approved.holdUntil } as const;
  });
  if ("refused" in result) throw refusal(result.refused);
  return result;
}

// admin-scope: the definer decides whether this admin or customer may cancel the one request named
async function cancel(
  scope: AdminScope | CustomerScope,
  input: { recoveryId: string; ip: string },
): Promise<{ cancelled: true }> {
  if (!UUID.test(input.recoveryId)) throw refusal("missing");
  const outcome = await transaction(scope, async (tx) => {
    const r = await cancelRecovery(scope, tx, input.recoveryId, null);
    if (r.outcome === "cancelled") {
      await audit(tx, {
        actor: scope,
        action: "customer.recovery_cancel",
        entity: "user",
        entityId: r.userId,
        meta: { recoveryId: input.recoveryId, source: r.source },
        ip: input.ip,
      });
    }
    return r.outcome;
  });
  if (outcome === "invalid") throw refusal("missing");
  if (outcome === "finished") throw new AppError("CONFLICT", RECOVERY_MESSAGES.finished);
  return { cancelled: true };
}

/** An admin owner or support cancels a live recovery (plan §4 "Cancel"). */
// admin-scope: an audited action on the one request named
export async function cancelAccountRecovery(
  scope: AdminScope,
  input: { recoveryId: string; ip: string },
): Promise<{ cancelled: true }> {
  requireRole(scope);
  return cancel(scope, input);
}

/** The signed-in customer cancels a recovery of their own account (Me's Cancel button, plan §4 [8]). */
export async function cancelOwnAccountRecovery(
  scope: CustomerScope,
  input: { recoveryId: string; ip: string },
): Promise<{ cancelled: true }> {
  return cancel(scope, input);
}
