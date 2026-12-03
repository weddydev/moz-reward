import "server-only";
import { newId } from "@/lib/id";
import { reasonProblem } from "@/lib/shop-admin";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { blockUser, unblockUser } from "@/server/repos/admin-customers";
import { audit } from "@/server/services/audit";

/*
 * Admin customer tools (P2-13, PRODUCT §16–17; plan docs/phases/P2-13-plan.md). Each action is one transaction
 * through a definer that re-checks the role (0063) and an audit row that never carries PII or the admin's free
 * text: a block's reason stays in `account_blocks`, where erasure can null it (design check M9).
 */

/** Lookup, detail, block and unblock (PRODUCT §16 "Customers"; plan §1): admin owner and support. */
export const CUSTOMER_ACTORS: readonly AdminRole[] = ["owner", "support"];

export const ADMIN_CUSTOMER_MESSAGES = {
  missing: "That customer couldn't be found.",
  erased: "This account has been erased.",
  admin: "Admin accounts are managed on the Team page.",
  already: "This account is already blocked.",
  notBlocked: "This account isn't blocked.",
} as const;

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

/** The trimmed reason, or a field error (10–500 characters). */
function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  const problem = reasonProblem(trimmed);
  if (problem) throw new AppError("VALIDATION", problem, { reason: [problem] });
  return trimmed;
}

export type BlockInput = { userId: string; reason: string; ip: string };

/** Blocks a customer account: no sign-in from now on, every session ended (plan §3). */
// admin-scope: an audited action on the one account named
export async function blockCustomer(
  scope: AdminScope,
  input: BlockInput,
): Promise<{ blocked: true }> {
  requireRole(scope, CUSTOMER_ACTORS);
  const reason = cleanReason(input.reason);
  await transaction(scope, async (tx) => {
    const blockId = newId();
    const outcome = await blockUser(scope, tx, { id: blockId, userId: input.userId, reason });
    switch (outcome) {
      case "blocked":
        break;
      case "missing":
        throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
      case "already":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.already);
      case "erased":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
      case "admin":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.admin);
    }
    await audit(tx, {
      actor: scope,
      action: "customer.block",
      entity: "user",
      entityId: input.userId,
      meta: { blockId, reasonLength: reason.length },
      ip: input.ip,
    });
  });
  return { blocked: true };
}

/** Ends a customer account's block: it can sign in again (plan §3). */
// admin-scope: an audited action on the one account named
export async function unblockCustomer(
  scope: AdminScope,
  input: BlockInput,
): Promise<{ unblocked: true }> {
  requireRole(scope, CUSTOMER_ACTORS);
  const reason = cleanReason(input.reason);
  await transaction(scope, async (tx) => {
    const outcome = await unblockUser(scope, tx, { userId: input.userId, reason });
    switch (outcome) {
      case "unblocked":
        break;
      case "missing":
        throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
      case "not_blocked":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.notBlocked);
      case "erased":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
    }
    await audit(tx, {
      actor: scope,
      action: "customer.unblock",
      entity: "user",
      entityId: input.userId,
      meta: { reasonLength: reason.length },
      ip: input.ip,
    });
  });
  return { unblocked: true };
}
