import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { deletionsDueBy, staleSelfDeletions } from "@/server/repos/account-deletion";
import { opsAlert } from "@/server/security/alert";
import { eraseRequest } from "./erasure-job";

/**
 * `scheduled:deletions-backstop` (hourly, P5-01 plan §2 [3] [12]). A customer's own deletion queues
 * `exports:customer-erase` at once; if that job is lost (a bad restore, a dead letter), this sweep erases a request
 * still pending an hour later, as the system, through the same routine. Only a request the customer opened
 * themself (`source = 'self'`, requested by the account) is erased here: an admin's request waits for the admin
 * owner's "Erase now". Then any deletion request (any source) still pending 5 days before its legal due date (one
 * calendar month) raises `erasure.overdue` (one alert per run: count and ids). A worker that is down is covered by
 * the outbox-age alert (RUNBOOK). Idempotent: an erased or finished request answers `already` / `not_pending`.
 */

export const DELETION_BACKSTOP_AFTER_MS = 3_600_000;
export const DELETION_ALERT_BEFORE_DUE_MS = 5 * 24 * 3_600_000;
const BATCH = 25;

export async function sweepPendingDeletions(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ erased: number; refused: number; overdue: number }> {
  let erased = 0;
  let refused = 0;
  const stale = await staleSelfDeletions(
    scope,
    new Date(now.getTime() - DELETION_BACKSTOP_AFTER_MS),
    BATCH,
  );
  for (const r of stale) {
    // The query already asks for source 'self'; the requester must also be the account itself.
    if (r.source !== "self" || r.requestedBy !== r.userId) continue;
    const result = await eraseRequest(r.id, { userId: null, kind: "system" });
    if ("erased" in result) erased += 1;
    else if ("refused" in result) refused += 1;
  }
  const due = await deletionsDueBy(
    scope,
    new Date(now.getTime() + DELETION_ALERT_BEFORE_DUE_MS),
    BATCH,
  );
  if (due.length > 0) {
    log().warn({ count: due.length }, "deletions-backstop: deletion requests near their due date");
    opsAlert("erasure.overdue", {
      count: due.length,
      requestIds: due.map((r) => r.id),
      earliestDueAt: due[0]?.dueAt.toISOString(),
    });
  }
  return { erased, refused, overdue: due.length };
}
