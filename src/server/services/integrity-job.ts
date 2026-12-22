import "server-only";
import { randomUUID } from "node:crypto";
import type { SystemScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { captureIntegrityIssues } from "@/server/observability/sentry";
import { recordIssues } from "@/server/repos/integrity";
import { opsAlert } from "@/server/security/alert";
import { limiterRedis } from "@/server/security/rate-limit";
import { findIntegrityIssues, INTEGRITY_BATCH } from "./integrity-checks";
import type { Redis } from "ioredis";

/**
 * Data-integrity reconciliation (P1-17; TESTING §10; ARCHITECTURE §4, §6). Nightly at 04:00 UK time, or when an
 * admin asks. Read-only: it compares and records, never "fixes". Checks:
 * - membership_counters: each membership's ledger, replayed through the loyalty engine, gives the cached
 *   progress and ingots completed, and progress is never below 0;
 * - receipt_numbers: per shop, 1..n with no gap and no repeat;
 * - reward_redeemed_twice, redeem_not_zero (every `redeem` row is 0 gold);
 * - request_approved_twice, approved_without_ledger, approved_without_receipt (15 min after approval).
 * Mismatches go to `integrity_issues` (one open row per check and entity; `detected_at` kept; resolved when a
 * later run no longer finds it), Sentry and the developers' ops alert (new ones only). One run at a time: a run
 * that finds another in progress skips with a log line. Keyset pages throughout; `timedSweep` alarms a slow or
 * missed run.
 */
export { INTEGRITY_BATCH };
/**
 * The lock outlives any healthy run (the sweep alarm is at 15 min) and frees itself if a worker dies. The run
 * renews it after each check; a run whose lock lapsed and was taken stops before it records anything, so two
 * runs never resolve each other's issues (P1-D close review).
 */
const LOCK_MS = 30 * 60_000;

export type IntegrityRun = {
  skipped: boolean;
  checkedMemberships: number;
  issues: number;
  newIssues: number;
  /** Open issues this run no longer found (the sweep's audit counts these too). */
  resolved: number;
};

const lockKey = (): string => `${env().REDIS_KEY_PREFIX}lock:integrity-check`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;

export async function runIntegrityCheck(
  scope: SystemScope,
  opts: {
    redis?: Redis;
    /** Tests only: small pages prove the keyset paging. */ batch?: {
      members: number;
      rows: number;
    };
  } = {},
): Promise<IntegrityRun> {
  const batch = opts.batch ?? INTEGRITY_BATCH;
  const redis = opts.redis ?? limiterRedis();
  const token = randomUUID();
  const got = await redis.set(lockKey(), token, "PX", LOCK_MS, "NX");
  if (got !== "OK") {
    log().info({ job: "integrity-check" }, "integrity check skipped: another run is in progress");
    return { skipped: true, checkedMemberships: 0, issues: 0, newIssues: 0, resolved: 0 };
  }
  const renew = async (): Promise<void> => {
    if (Number(await redis.eval(RENEW, 1, lockKey(), token, LOCK_MS)) !== 1)
      throw new Error("integrity check lock lost: another run may hold it; nothing recorded");
  };
  try {
    const { found, checkedMemberships } = await findIntegrityIssues(scope, {
      batch,
      between: renew,
    });

    let total = 0;
    let resolved = 0;
    const fresh: Record<string, number> = {};
    for (const [check, issues] of found) {
      await renew();
      total += issues.length;
      const recorded = await recordIssues(scope, check, issues);
      resolved += recorded.resolved;
      if (recorded.fresh.length > 0) fresh[check] = recorded.fresh.length;
    }
    const newIssues = Object.values(fresh).reduce((a, b) => a + b, 0);
    if (newIssues > 0) {
      opsAlert("integrity.issue", { new: newIssues, open: total, ...fresh });
      captureIntegrityIssues(fresh);
    }
    return {
      skipped: false,
      checkedMemberships,
      issues: total,
      newIssues,
      resolved,
    };
  } finally {
    await redis.eval(RELEASE, 1, lockKey(), token).catch((err: unknown) => {
      log().error({ err }, "integrity check lock release failed");
    });
  }
}
