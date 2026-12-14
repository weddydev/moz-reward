"use server";

import { normaliseShopCode } from "@/lib/codes";
import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import {
  approveAccountRecovery,
  cancelAccountRecovery,
  openAccountRecovery,
} from "@/server/services/account-recovery";
import {
  blockCustomer,
  CUSTOMER_ACTORS,
  type CustomerSearchResult,
  searchCustomers,
  unblockCustomer,
} from "@/server/services/admin-customers";
import { listAdminShopsPage } from "@/server/services/admin-shops";
import { COMPLAINT_HANDLERS, progressComplaint } from "@/server/services/complaints";
import { escapeLike } from "@/server/services/customer-search";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { eraseCustomerNow } from "@/server/services/erasure";
import {
  complaintProgressInput,
  customerReasonInput,
  customerSearchInput,
  dataRequestInput,
  eraseInput,
  openRecoveryInput,
  recoveryIdInput,
  recoveryShopSearchInput,
  stepUpEraseInput,
  stepUpRecoveryInput,
} from "./input";
import { filtersOf } from "./view";

/**
 * Admin Customers actions (P2-13, PRODUCT §16; plan docs/phases/P2-13-plan.md §1–6). The admin gate
 * (requireAdminRole: MFA session, IP allowlist C-24) allows admin owner and support (erasure: owner only); the
 * services check the role again and the definers (0071–0075) a third time. Limits fail closed: these read personal
 * data or change an account. Approving a recovery and erasing need a fresh TOTP step-up bound to the request or
 * the account, asked for first with the matching `stepUpFor…Action`.
 */

const ERASERS: readonly AdminRole[] = ["owner"];

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";

const withSession =
  (roles: readonly AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(roles, p),
    sessionId: p?.sessionId,
  });

/** The step-up's "no authenticator" answer names exports; here it says what the admin can do instead. */
async function stepUp(run: () => Promise<void>): Promise<{ confirmed: true }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err) && err.message === NO_AUTHENTICATOR_MESSAGE) {
      throw new AppError("FORBIDDEN", STEP_UP_NO_AUTHENTICATOR);
    }
    throw err;
  }
  return { confirmed: true };
}

/** One page of the lookup. What was typed travels in this POST body only. */
export const searchCustomersAction = defineAction({
  name: "admin-customers.search",
  input: customerSearchInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }): Promise<CustomerSearchResult> =>
    searchCustomers(scope, {
      q: input.q,
      filters: filtersOf(input.filter),
      after: input.after,
      ip,
    }),
});

export const blockCustomerAction = defineAction({
  name: "admin-customers.block",
  input: customerReasonInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => blockCustomer(scope, { ...input, ip }),
});

export const unblockCustomerAction = defineAction({
  name: "admin-customers.unblock",
  input: customerReasonInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => unblockCustomer(scope, { ...input, ip }),
});

export type RecoveryShopOption = { id: string; name: string; town: string | null; code: string };

/** How many shops the recovery form's shop picker offers for one search. */
const RECOVERY_SHOP_OPTIONS = 8;

/**
 * The "last shop visited" picker of the recovery form (plan §4): shops whose name contains the text or whose code
 * is it, every status (a closed shop can be the last one visited). The shops list's own audited read.
 */
export const findRecoveryShopsAction = defineAction({
  name: "admin-customers.recovery.shops",
  input: recoveryShopSearchInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: async (input, scope): Promise<RecoveryShopOption[]> => {
    const q = input.q.trim();
    if (q.length < 2) return [];
    const page = await listAdminShopsPage(scope, {
      filters: {
        status: null,
        plan: null,
        region: null,
        category: null,
        namePattern: `%${escapeLike(q)}%`,
        code: normaliseShopCode(q),
      },
      after: null,
    });
    return page.items
      .slice(0, RECOVERY_SHOP_OPTIONS)
      .map((s) => ({ id: s.id, name: s.name, town: s.town, code: s.shopCode }));
  },
});

/**
 * Opens a recovery from the customer's three proofs (plan §4 "Open"). The service has its own per-admin limit
 * (10 an hour, audited refusals); this one only stops a flood.
 */
export const openRecoveryAction = defineAction({
  name: "admin-customers.recovery.open",
  input: openRecoveryInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => openAccountRecovery(scope, { ...input, ip }),
});

export const stepUpForRecoveryAction = defineAction({
  name: "admin-customers.recovery.step-up",
  input: stepUpRecoveryInput,
  authorize: withSession(CUSTOMER_ACTORS),
  handler: (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return stepUp(() =>
      stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          recoveryId: input.recoveryId,
          purpose: "customer-recovery",
        },
        code: input.code,
        ip,
      }),
    );
  },
});

export const approveRecoveryAction = defineAction({
  name: "admin-customers.recovery.approve",
  input: recoveryIdInput,
  authorize: withSession(CUSTOMER_ACTORS),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    const out = await approveAccountRecovery(scope, { ...input, sessionId, ip });
    return { holdUntil: out.holdUntil.toISOString() };
  },
});

export const cancelRecoveryAction = defineAction({
  name: "admin-customers.recovery.cancel",
  input: recoveryIdInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => cancelAccountRecovery(scope, { ...input, ip }),
});

/** Opens an export or a deletion request (asking again returns the open one, same due date). */
export const openDataRequestAction = defineAction({
  name: "admin-customers.data-request.open",
  input: dataRequestInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: async (input, scope, { ip }) => {
    const out = await openCustomerDataRequest(scope, { ...input, ip });
    return { status: out.status, dueAt: out.request.dueAt.toISOString() };
  },
});

export const stepUpForEraseAction = defineAction({
  name: "admin-customers.erase.step-up",
  input: stepUpEraseInput,
  authorize: withSession(ERASERS),
  handler: (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return stepUp(() =>
      stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          customerId: input.userId,
          purpose: "customer-erase",
        },
        code: input.code,
        ip,
      }),
    );
  },
});

/** Queues the erasure (plan §6 [21]): an open deletion request, the member ID typed, then the step-up. */
export const eraseCustomerAction = defineAction({
  name: "admin-customers.erase",
  input: eraseInput,
  authorize: withSession(ERASERS),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return eraseCustomerNow(scope, { ...input, sessionId, ip });
  },
});

/**
 * P5-01 step E (C-314): an admin owner or support marks a data protection complaint acknowledged (the written
 * acknowledgement was sent) or closed. Forward only, never their own complaint (service, RLS and guard).
 */
export const progressComplaintAction = defineAction({
  name: "admin-customers.complaint.progress",
  input: complaintProgressInput,
  authorize: (_input, p) => requireAdminRole(COMPLAINT_HANDLERS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => progressComplaint(scope, { ...input, ip }),
});
