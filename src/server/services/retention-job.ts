import "server-only";
import { PURGE_RULE_KEYS, type PurgeRuleKey } from "@/lib/retention";
import type { SystemScope } from "@/server/authz/scope";
import { dropExpiredAuditPartitions } from "@/server/repos/partitions";
import {
  dropExpiredNotificationPartitions,
  flagInactiveBatch,
  purgeBatch,
  unflagActiveBatch,
} from "@/server/repos/retention";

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
  inactiveFlagged: number;
  inactiveCleared: number;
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
    inactiveFlagged: 0,
    inactiveCleared: 0,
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

  if (!inBudget()) return result;
  result.notificationMonths = await dropExpiredNotificationPartitions(scope, MAX_PARTITION_DROPS);
  if (!inBudget()) return result;
  result.auditMonths = await dropExpiredAuditPartitions(scope, MAX_PARTITION_DROPS);

  let afterId: string | null = null;
  for (;;) {
    if (!inBudget()) return result;
    const page = await flagInactiveBatch(scope, afterId, batch);
    result.inactiveFlagged += page.flagged;
    if (page.lastId === null) break;
    afterId = page.lastId;
  }
  for (;;) {
    if (!inBudget()) return result;
    const n = await unflagActiveBatch(scope, batch);
    result.inactiveCleared += n;
    if (n < batch) break;
  }
  return result;
}
