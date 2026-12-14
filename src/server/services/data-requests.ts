import "server-only";
import { newId } from "@/lib/id";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import { readAdminCustomerAccount } from "@/server/repos/admin-customers";
import {
  countOwnRequestsSince,
  type DataRequestKind,
  type DataRequestView,
  insertDataRequest,
  readOpenDataRequest,
} from "@/server/repos/data-requests";
import { ACCOUNT_DELETION_MESSAGES } from "@/server/services/account-deletion";
import { ADMIN_CUSTOMER_MESSAGES, CUSTOMER_ACTORS } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";

/*
 * Data requests (P2-13 step C, PRODUCT §16–17, COMPLIANCE §2.7; plan §5). An admin owner or support opens an export
 * or a deletion request for a customer; a customer asks for their own export. One open request per (user, kind):
 * asking again returns the open one with the same due date (the partial unique index decides a race). An export
 * request queues `exports:dsar-export` with the request id only; the worker builds the file (dsar-export-job.ts).
 * A deletion request waits for an admin's erasure (step E).
 */

/** A customer may ask for their own export this many times in 30 days (DECISIONS 3 Dec, P2-13 step C). */
export const SELF_EXPORTS_PER_30_DAYS = 3;
const THIRTY_DAYS_MS = 30 * 24 * 3_600_000;

export const DATA_REQUEST_MESSAGES = {
  selfLimit: `You can ask for a copy of your data ${String(SELF_EXPORTS_PER_30_DAYS)} times in 30 days. Please try again later.`,
} as const;

export type DataRequestOpened = {
  status: "opened" | "already-open";
  request: DataRequestView;
};

// admin-scope: one INSERT in the caller's own name about the one account named, audited in the same transaction
async function openRequest(
  scope: AdminScope | CustomerScope,
  input: { userId: string; kind: DataRequestKind; ip: string },
  check: (tx: Transaction) => Promise<void>,
): Promise<DataRequestOpened> {
  try {
    const request = await transaction(scope, async (tx) => {
      await check(tx);
      const row = await insertDataRequest(scope, tx, {
        id: newId(),
        userId: input.userId,
        kind: input.kind,
      });
      if (row.kind === "export") {
        await writeOutbox(scope, tx, "exports", "dsar-export", { requestId: row.id });
      }
      await audit(tx, {
        actor: scope,
        action: "data_request.opened",
        entity: "data_request",
        entityId: row.id,
        meta: { kind: row.kind, source: row.source, userId: row.userId },
        ip: input.ip,
      });
      return row;
    });
    return { status: "opened", request };
  } catch (err) {
    if (pgError(err).code !== PG.UNIQUE_VIOLATION) throw err;
    const open = await readOpenDataRequest(scope, input.userId, input.kind);
    if (open) return { status: "already-open", request: open };
    // The open one finished in between: nothing is open now; asking again opens a new one.
    throw new AppError("CONFLICT");
  }
}

/**
 * An admin owner or support opens an export or deletion request for a customer account (plan §1). Refused for an
 * unknown, erased or admin account.
 */
// admin-scope: an audited action on the one account named
export async function openCustomerDataRequest(
  scope: AdminScope,
  input: { userId: string; kind: DataRequestKind; ip: string },
): Promise<DataRequestOpened> {
  if (!CUSTOMER_ACTORS.includes(scope.role)) throw new AppError("FORBIDDEN");
  const existing = await readOpenDataRequest(scope, input.userId, input.kind);
  if (existing) return { status: "already-open", request: existing };
  return openRequest(scope, input, async (tx) => {
    const account = await readAdminCustomerAccount(scope, tx, input.userId);
    if (!account) throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
    if (account.erasedAt) throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
    if (account.isAdmin) throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.admin);
  });
}

/** The signed-in customer asks for a copy of their own data (PRODUCT §17; at most 3 in 30 days). */
export async function requestOwnDataExport(
  scope: CustomerScope,
  input: { ip: string; now?: Date },
): Promise<DataRequestOpened> {
  const existing = await readOpenDataRequest(scope, scope.userId, "export");
  if (existing) return { status: "already-open", request: existing };
  // P5-01 (plan §2 [4]): no new copy while the account's own deletion is under way (the erasure deletes it anyway).
  if (await readOpenDataRequest(scope, scope.userId, "deletion")) {
    throw new AppError("CONFLICT", ACCOUNT_DELETION_MESSAGES.exportWhileDeleting);
  }
  const now = input.now ?? new Date();
  const recent = await countOwnRequestsSince(
    scope,
    "export",
    new Date(now.getTime() - THIRTY_DAYS_MS),
  );
  if (recent >= SELF_EXPORTS_PER_30_DAYS) {
    throw new AppError("RATE_LIMITED", DATA_REQUEST_MESSAGES.selfLimit);
  }
  return openRequest(scope, { userId: scope.userId, kind: "export", ip: input.ip }, () =>
    Promise.resolve(),
  );
}
