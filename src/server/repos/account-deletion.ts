import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { CustomerScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { dataRequests } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * P5-01 self-service deletion (plan docs/plans/p5-01.md §2; migration 0139). The definer `customer_deletion_start`
 * (owner moz_deletion_start) is the only writer of a customer's own deletion request; the backstop reads pending
 * deletion requests as the worker.
 */

export type DeletionStartOutcome =
  | { outcome: "started" | "pending"; requestId: string }
  | { outcome: "forbidden" | "admin" | "sole_owner" | "team" };

/** Runs `customer_deletion_start` for the signed-in customer, in the caller's transaction. */
export async function startDeletionRow(
  scope: CustomerScope,
  tx: Transaction,
  newRequestId: string,
): Promise<DeletionStartOutcome> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: string; request_id: string | null }>(
        sql`SELECT outcome, request_id FROM public.customer_deletion_start(${newRequestId}::uuid)`,
      ),
    tx,
  );
  const row = [...rows][0];
  if ((row?.outcome === "started" || row?.outcome === "pending") && row.request_id) {
    return { outcome: row.outcome, requestId: row.request_id };
  }
  if (row?.outcome === "admin" || row?.outcome === "sole_owner" || row?.outcome === "team") {
    return { outcome: row.outcome };
  }
  return { outcome: "forbidden" };
}

export type PendingDeletion = {
  id: string;
  userId: string;
  source: "admin" | "self" | "retention";
  requestedBy: string | null;
  requestedAt: Date;
  dueAt: Date;
};

const pendingDeletionColumns = {
  id: dataRequests.id,
  userId: dataRequests.userId,
  source: dataRequests.source,
  requestedBy: dataRequests.requestedBy,
  requestedAt: dataRequests.requestedAt,
  dueAt: dataRequests.dueAt,
};

/** Self-service deletion requests still pending that were opened at or before `before` (oldest first). */
export async function staleSelfDeletions(
  scope: SystemScope,
  before: Date,
  limit: number,
): Promise<PendingDeletion[]> {
  return withScope(scope, (q) =>
    q
      .select(pendingDeletionColumns)
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.kind, "deletion"),
          eq(dataRequests.source, "self"),
          eq(dataRequests.status, "pending"),
          lte(dataRequests.requestedAt, before),
        ),
      )
      .orderBy(asc(dataRequests.requestedAt))
      .limit(limit),
  );
}

/** Every pending deletion request (any source) due at or before `dueBy` (soonest first). */
export async function deletionsDueBy(
  scope: SystemScope,
  dueBy: Date,
  limit: number,
): Promise<PendingDeletion[]> {
  return withScope(scope, (q) =>
    q
      .select(pendingDeletionColumns)
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.kind, "deletion"),
          eq(dataRequests.status, "pending"),
          lte(dataRequests.dueAt, dueBy),
        ),
      )
      .orderBy(asc(dataRequests.dueAt))
      .limit(limit),
  );
}

/** Whether the account's own deletion request is pending (the export-ready mail skips such an account [11]). */
export async function hasPendingSelfDeletion(scope: SystemScope, userId: string): Promise<boolean> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ id: dataRequests.id })
      .from(dataRequests)
      .where(
        and(
          eq(dataRequests.userId, userId),
          eq(dataRequests.kind, "deletion"),
          eq(dataRequests.source, "self"),
          eq(dataRequests.status, "pending"),
        ),
      )
      .limit(1),
  );
  return row !== undefined;
}
