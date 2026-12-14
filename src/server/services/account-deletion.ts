import "server-only";
import { newId } from "@/lib/id";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import { startDeletionRow } from "@/server/repos/account-deletion";
import { audit } from "@/server/services/audit";

/*
 * Self-service account deletion (P5-01, PRODUCT §17, COMPLIANCE §2; plan docs/plans/p5-01.md §2). The signed-in
 * customer confirms; `customer_deletion_start` (migration 0139) opens the deletion request and signs every device
 * out, voids live codes and ends open requests and exports, all in this transaction with the `exports:customer-erase`
 * outbox row (run as the customer, the one erasure routine) and the audit row. No cooling-off: PRODUCT §17 asks for
 * the erasure "within 30 days", and the confirm page says it can't be undone (DECISIONS 14 Dec). Business accounts are
 * refused (support deletes them through an admin deletion request). The hourly backstop (jobs/erasure-backstop.ts)
 * finishes a request whose job was lost.
 */

/** The confirm needs a sign-in this recent (plan §2 [10]); older → REAUTH_REQUIRED and a fresh sign-in link. */
export const DELETION_FRESH_SIGN_IN_MIN = 15;

export const ACCOUNT_DELETION_MESSAGES = {
  reauth: `For your safety, please sign in again to delete your account (your last sign-in was over ${String(DELETION_FRESH_SIGN_IN_MIN)} minutes ago).`,
  team: "Your account is part of a shop team or the admin team, so it can't be deleted here. Please ask Moz Rewards support to delete it.",
  soleOwner:
    "You're the only owner of a shop. Transfer ownership or close the shop first, then ask Moz Rewards support to delete your account.",
  exportWhileDeleting:
    "Your account is being deleted, so we can't prepare a copy of your data now.",
} as const;

/** Whether a session that started at `sessionCreatedAt` may still confirm a deletion (the page asks before the press). */
export function deletionSignInFresh(sessionCreatedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - sessionCreatedAt.getTime() <= DELETION_FRESH_SIGN_IN_MIN * 60_000;
}

export type DeletionStarted = { status: "started" | "pending"; requestId: string };

/**
 * Starts the signed-in customer's own deletion. `sessionCreatedAt` is the current session's start (from the policy,
 * never the client); `now` is for tests.
 */
export async function startOwnDeletion(
  scope: CustomerScope,
  input: { sessionCreatedAt: Date; ip: string; now?: Date },
): Promise<DeletionStarted> {
  const now = input.now ?? new Date();
  if (!deletionSignInFresh(input.sessionCreatedAt, now)) {
    throw new AppError("REAUTH_REQUIRED", ACCOUNT_DELETION_MESSAGES.reauth);
  }
  return transaction(scope, async (tx) => {
    const started = await startDeletionRow(scope, tx, newId());
    switch (started.outcome) {
      case "started":
      case "pending":
        await writeOutbox(scope, tx, "exports", "customer-erase", { requestId: started.requestId });
        await audit(tx, {
          actor: scope,
          action: "customer.deletion_requested",
          entity: "user",
          entityId: scope.userId,
          meta: { requestId: started.requestId },
          ip: input.ip,
        });
        return { status: started.outcome, requestId: started.requestId };
      case "sole_owner":
        throw new AppError("CONFLICT", ACCOUNT_DELETION_MESSAGES.soleOwner);
      case "admin":
      case "team":
        throw new AppError("CONFLICT", ACCOUNT_DELETION_MESSAGES.team);
      case "forbidden":
        throw new AppError("FORBIDDEN");
    }
  });
}
