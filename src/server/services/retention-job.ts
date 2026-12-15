import "server-only";
import { PURGE_RULE_KEYS, type PurgeRuleKey } from "@/lib/retention";
import type { SystemScope } from "@/server/authz/scope";
import { discardUploadsNow } from "@/server/jobs/images-pipeline";
import { log } from "@/server/log";
import { dropExpiredAuditPartitions } from "@/server/repos/partitions";
import {
  dropExpiredNotificationPartitions,
  flagInactiveBatch,
  purgeBatch,
  readInactiveCursor,
  saveInactiveCursor,
  type ScanCursor,
  unflagActiveBatch,
} from "@/server/repos/retention";
import { releasedListingPhotos } from "@/server/repos/uploads";
import { opsAlert, securityAlert } from "@/server/security/alert";

/** Rows per batch; each batch is its own transaction. */
export const RETENTION_BATCH = 1_000;
/** A run stops starting new batches after this long; the next day's run carries on where it stopped. */
export const RETENTION_BUDGET_MS = 10 * 60_000;
/** Months dropped per table per run at most (a year's backlog, should a run have been missed for months). */
const MAX_PARTITION_DROPS = 12;

export type RetentionResult = Record<PurgeRuleKey, number> & {
  notificationMonths: number;
  /** Whole audit_logs months dropped past 2 years (P2-13 step F2). */
  auditMonths: number;
  /** P5-07 (C-300): audit months past 2 years the drop refused (not exported, or counts differ; alerted). */
  auditMonthsRefused: number;
  inactiveFlagged: number;
  inactiveCleared: number;
  /** P4-01 step F: released listing photos whose files were deleted (a purged listing's, after the row rules). */
  listingPhotoFiles: number;
  /** 1 when the run stopped at its time budget with work left (the runtime alarm's "slow" sees it too). */
  budgetHit: number;
};

export type RetentionOptions = {
  batch?: number;
  budgetMs?: number;
  /** Milliseconds; injected by tests to stop a run part-way. */
  clock?: () => number;
};

/**
 * `scheduled:retention` (daily, 04:15 UK time; P2-13 step F, COMPLIANCE §2.6, plan §7). Applies the retention
 * schedule as the worker: each row rule in keyset batches until nothing is past its period, then whole notifications
 * months past 12 months (C-90) and whole audit_logs months past 2 years (step F2), then the inactive-account review
 * flags (never a deletion). The ledger, receipts and rewards are never touched (none of the statements names them; the database guards repeat each rule's condition).
 * Counts only: the `system.sweep` audit row and the log carry numbers, never a row's content.
 */
export async function runRetention(
  scope: SystemScope,
  opts: RetentionOptions = {},
): Promise<RetentionResult> {
  const batch = opts.batch ?? RETENTION_BATCH;
  const budgetMs = opts.budgetMs ?? RETENTION_BUDGET_MS;
  const clock = opts.clock ?? (() => performance.now());
  const start = clock();
  const result: RetentionResult = {
    ...(Object.fromEntries(PURGE_RULE_KEYS.map((k) => [k, 0])) as Record<PurgeRuleKey, number>),
    notificationMonths: 0,
    auditMonths: 0,
    auditMonthsRefused: 0,
    inactiveFlagged: 0,
    inactiveCleared: 0,
    listingPhotoFiles: 0,
    budgetHit: 0,
  };
  const inBudget = (): boolean => {
    if (clock() - start < budgetMs) return true;
    result.budgetHit = 1;
    return false;
  };

  for (const rule of PURGE_RULE_KEYS) {
    for (;;) {
      if (!inBudget()) return result;
      const n = await purgeBatch(scope, rule, batch);
      result[rule] += n;
      if (n < batch) break;
    }
  }

  result.listingPhotoFiles = await discardReleasedListingPhotos(scope, { batch, inBudget });
  if (result.budgetHit) return result;

  if (!inBudget()) return result;
  result.notificationMonths = await dropExpiredNotificationPartitions(scope, MAX_PARTITION_DROPS);
  if (!inBudget()) return result;
  const audit = await dropExpiredAuditPartitions(scope, MAX_PARTITION_DROPS);
  result.auditMonths = audit.dropped;
  // C-300 (MED-6): a month past 2 years left in place: not exported yet, or its rows don't match the export.
  for (const refused of audit.refused) {
    result.auditMonthsRefused += 1;
    opsAlert("audit.drop_refused", refused);
    if (refused.reason === "count_mismatch")
      securityAlert("audit.integrity", { check: "month_count", ...refused }, { urgent: true });
  }

  result.inactiveFlagged = await flagInactiveAccounts(scope, { batch, inBudget });
  if (result.budgetHit) return result;
  for (;;) {
    if (!inBudget()) return result;
    const n = await unflagActiveBatch(scope, batch);
    result.inactiveCleared += n;
    if (n < batch) break;
  }
  return result;
}

/**
 * P4-01 step F (COMPLIANCE §2.6 "Marketplace listings: 30 days after end"): the files of the listing photos the
 * `listingPhotos` rule released (private variants and any public copy) go in the same run, so a listing 31 days past
 * its end has no photo object left. A storage failure is logged and left to the hourly uploads sweep, which discards
 * released photos a day on; the rest of the run carries on. Returns how many photos it discarded.
 */
async function discardReleasedListingPhotos(
  scope: SystemScope,
  opts: { batch: number; inBudget: () => boolean },
): Promise<number> {
  let discarded = 0;
  try {
    for (;;) {
      if (!opts.inBudget()) return discarded;
      const rows = await releasedListingPhotos(scope, opts.batch);
      discarded += await discardUploadsNow(scope, rows, "released");
      if (rows.length < opts.batch) break;
    }
  } catch (err) {
    log().warn({ err, discarded }, "retention: listing photo files left to the uploads sweep");
  }
  return discarded;
}

/**
 * The inactive-account review flags (P2-C close, code review M4). The scan keeps its place between runs
 * (`job_cursors`): a run carries on from where the last one stopped to the end of the stale accounts, then from the
 * start up to that place, so every stale account is reached even when each run's budget runs out part-way. A run
 * that gets round saves no place (the next one starts at the beginning). Returns how many it flagged.
 */
export async function flagInactiveAccounts(
  scope: SystemScope,
  opts: { batch: number; inBudget: () => boolean },
): Promise<number> {
  const start = await readInactiveCursor(scope);
  const passes: { from: ScanCursor; until: ScanCursor }[] = start
    ? [
        { from: start, until: null },
        { from: null, until: start },
      ]
    : [{ from: null, until: null }];
  let flagged = 0;
  for (const pass of passes) {
    let after = pass.from;
    for (;;) {
      if (!opts.inBudget()) return flagged;
      const page = await flagInactiveBatch(scope, after, opts.batch, pass.until);
      flagged += page.flagged;
      if (page.last === null) break;
      after = page.last;
      await saveInactiveCursor(scope, after);
    }
  }
  await saveInactiveCursor(scope, null);
  return flagged;
}
