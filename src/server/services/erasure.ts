import "server-only";
import { normaliseMemberId } from "@/lib/code-format";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import { readAdminCustomerAccount } from "@/server/repos/admin-customers";
import { readOpenDataRequest } from "@/server/repos/data-requests";
import { customerErasureBlocker, type ErasureBlocker } from "@/server/repos/erasure";
import { ADMIN_CUSTOMER_MESSAGES } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";

/*
 * "Erase now" (P2-13 step E, PRODUCT §16–17; plan §1, §6 [21]): an admin owner erases a customer account that has an
 * open deletion request, after a TOTP step-up bound to that account and typing its member ID. The action checks who
 * can be erased (so "transfer ownership or close the shop first" is answered at once), queues `exports:customer-erase`
 * with the request id, and audits; the job does the erasure (erasure-job.ts). The step-up grant is used last, so a
 * refusal keeps it.
 */

export const ERASURE_MESSAGES = {
  noRequest: "Open a deletion request for this customer first.",
  /** The refusal names the field the erase dialog shows: the member ID, or the email for an account without one. */
  memberId: "Type the customer's member ID to confirm.",
  email: "Type the customer's email address to confirm.",
  soleOwner:
    "This customer is the only owner of a shop. Transfer ownership or close the shop first.",
  stepUp: "Confirm with your authenticator app to erase this account.",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function blockerError(blocker: ErasureBlocker): AppError {
  switch (blocker) {
    case "missing":
      return new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
    case "erased":
      return new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
    case "admin":
      return new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.admin);
    case "sole_owner":
      return new AppError("CONFLICT", ERASURE_MESSAGES.soleOwner);
  }
}

export type EraseInput = {
  userId: string;
  /** The member ID the admin typed to confirm (ignoring case and spaces; the email for an account without one). */
  memberId: string;
  sessionId: string;
  ip: string;
};

/** Queues the erasure of one customer account (admin owner only). */
// admin-scope: an audited action on the one account named, behind a step-up bound to it
export async function eraseCustomerNow(
  scope: AdminScope,
  input: EraseInput,
): Promise<{ queued: true; requestId: string }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  if (!UUID.test(input.userId)) throw blockerError("missing");
  const result = await transaction(scope, async (tx) => {
    const account = await readAdminCustomerAccount(scope, tx, input.userId);
    if (!account) return { refused: "missing" } as const;
    const blocker = await customerErasureBlocker(scope, tx, input.userId);
    if (blocker) {
      await audit(tx, {
        actor: scope,
        action: "customer.erase_refused",
        entity: "user",
        entityId: input.userId,
        meta: { reason: blocker },
        ip: input.ip,
      });
      return { refused: blocker } as const;
    }
    const request = await readOpenDataRequest(scope, input.userId, "deletion");
    if (!request) return { refused: "no_request" } as const;
    // An account that never joined a shop has no member ID: its email address is typed instead.
    // The admin sees the ID as "A3W-ZBV": it matches with or without the dash, in either case.
    const matches = account.profile
      ? normaliseMemberId(input.memberId) === account.profile.memberId
      : input.memberId.replace(/\s+/g, "").toLowerCase() === account.email.toLowerCase();
    if (!matches) return { refused: account.profile ? "member_id" : "email" } as const;
    await writeOutbox(scope, tx, "exports", "customer-erase", { requestId: request.id });
    await audit(tx, {
      actor: scope,
      action: "customer.erase_requested",
      entity: "user",
      entityId: input.userId,
      meta: { requestId: request.id },
      ip: input.ip,
    });
    const granted = await consumeStepUp({
      sessionId: input.sessionId,
      userId: scope.userId,
      customerId: input.userId,
      purpose: "customer-erase",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", ERASURE_MESSAGES.stepUp);
    return { requestId: request.id } as const;
  });
  if ("refused" in result) {
    if (result.refused === "no_request") throw new AppError("CONFLICT", ERASURE_MESSAGES.noRequest);
    if (result.refused === "member_id" || result.refused === "email") {
      const message = ERASURE_MESSAGES[result.refused === "email" ? "email" : "memberId"];
      throw new AppError("VALIDATION", message, { memberId: [message] });
    }
    throw blockerError(result.refused);
  }
  return { queued: true, requestId: result.requestId };
}
