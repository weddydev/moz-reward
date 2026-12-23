import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import {
  deletionsDueBy,
  erasedWithFilesLeft,
  staleSelfDeletions,
} from "@/server/repos/account-deletion";
import { opsAlert } from "@/server/security/alert";
import { eraseRequest, removeErasedFiles } from "./erasure-job";

/**
 * `scheduled:deletions-backstop` (hourly, P5-01 plan §2 [3] [12]). A customer's own deletion queues
 * `exports:customer-erase` at once; if that job is lost (a bad restore, a dead letter), this sweep erases a request
 * still pending an hour later, as the system, through the same routine. Only a request the customer opened
 * themself (`source = 'self'`, requested by the account) or confirmed (`self_confirmed_at`, an hour from the confirm)
 * is erased here: any other admin's request waits for the admin owner's "Erase now". An account already erased (any source) whose stored files couldn't be deleted then is tidied
 * here, every hour until they are gone. Each request is handled on its own: one that fails is logged by its id and
 * never stops the rest or the alert, and the run fails at the end. Then any deletion request (any source) still
 * pending 5 days before its legal due date (one calendar month) raises `erasure.overdue` (one alert per run: count
 * and ids). A worker that is down is covered by the outbox-age alert (RUNBOOK). Idempotent: an erased or finished
 * request answers `already` / `not_pending`. Each step takes the oldest accounts first, `PER_RUN` at most and for
 * `STEP_MS` at most, so a few that always fail can't hold back newer ones or make the run late.
 */

export const DELETION_BACKSTOP_AFTER_MS = 3_600_000;
export const DELETION_ALERT_BEFORE_DUE_MS = 5 * 24 * 3_600_000;
/** Ids the due-date alert names. */
const BATCH = 25;
/** Normally there are none: far above any number of accounts that could keep failing. */
const PER_RUN = 500;
/** Two steps inside the sweep's `maxRunSec` (300 s, sweeps.ts). */
const STEP_MS = 2 * 60_000;

export async function sweepPendingDeletions(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ erased: number; refused: number; overdue: number; files: number }> {
  let erased = 0;
  let refused = 0;
  let files = 0;
  let failed = 0;
  const each = async (requestId: string, run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (err) {
      failed += 1;
      // The error's kind only: a storage or database message can carry a file key or a value.
      log().error(
        { requestId, error: err instanceof Error ? err.name : "unknown" },
        "deletions-backstop: a deletion request failed; it is tried again next hour",
      );
    }
  };
  // Before this run's erasures, so one whose files fail now waits for the next run.
  let stopAt = Date.now() + STEP_MS;
  for (const r of await erasedWithFilesLeft(scope, PER_RUN)) {
    if (Date.now() > stopAt) break;
    await each(r.id, async () => {
      files += await removeErasedFiles(scope, r.userId);
    });
  }
  const stale = await staleSelfDeletions(
    scope,
    new Date(now.getTime() - DELETION_BACKSTOP_AFTER_MS),
    PER_RUN,
  );
  stopAt = Date.now() + STEP_MS;
  for (const r of stale) {
    if (Date.now() > stopAt) break;
    // The query already asks for these; an own request's requester must also be the account itself.
    if (r.selfConfirmedAt === null && (r.source !== "self" || r.requestedBy !== r.userId)) continue;
    await each(r.id, async () => {
      const result = await eraseRequest(r.id, { userId: null, kind: "system" });
      if ("erased" in result) erased += 1;
      else if ("refused" in result) refused += 1;
    });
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
  if (failed > 0) throw new Error(`deletions-backstop: ${String(failed)} request(s) failed`);
  return { erased, refused, overdue: due.length, files };
}
