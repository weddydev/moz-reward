import "server-only";
import { stat, statfs } from "node:fs/promises";
import { reviewSwitch, reviewSwitchOn } from "@/server/auth/review-access";
import { REVIEW_SESSION_MAX_MS, REVIEW_USER_ID } from "@/server/auth/review-account";
import { systemScope } from "@/server/authz/scope";
import { cacheRedis } from "@/server/cache";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { type Alerter, type RaiseResult, sharedAlerter } from "@/server/ops/alerts";
import {
  BACKUP_STORAGE_BUDGET_BYTES,
  evaluateHealth,
  type HealthSnapshot,
  parseRedisMemory,
} from "@/server/ops/health-rules";
import {
  PROVIDER_HEARTBEATS,
  R2_FREE,
  UPTIMEROBOT_FREE_MONITORS,
} from "@/server/ops/provider-usage";
import { SWEEP_NAMES, sweepHeartbeat } from "@/server/ops/sweeps";
import { readUsage } from "@/server/ops/usage";
import { realtimeConnections } from "@/server/realtime/presence";
import { notificationMonthsAhead } from "@/server/repos/notifications";
import {
  archiverStatus,
  databaseSizeBytes,
  failedJobStats,
  heartbeats,
  writeOpsSnapshot,
} from "@/server/repos/ops";
import { staleOutbox } from "@/server/repos/outbox";
import { partitionMonthsAhead } from "@/server/repos/partitions";
import {
  deleteReviewSessionsUpTo,
  deleteStaleSyntheticSessions,
  deleteUserSessions,
} from "@/server/repos/sessions";
import { limiterRedis } from "@/server/security/rate-limit";
import { cleanReviewContent, refreshReviewContent } from "@/server/services/review-content";
import { getQueue } from "./queues";
import { HEARTBEAT_NAME, QUEUE_NAMES } from "./registry";
import type { Redis } from "ioredis";

/**
 * The health monitor (P0-13, ARCHITECTURE §11): runs inside the worker process on its own timer, **not** as a
 * BullMQ job, so it keeps checking — and emailing — while redis-queue is down. Every minute it collects a
 * snapshot, evaluates the thresholds (health-rules.ts), raises the alerts (deduplicated per kind) and flushes
 * the held-back counts, stores the snapshot for the admin System page and marks itself alive in Redis for
 * `/api/health/worker`. One worker process at launch (ARCHITECTURE §9), so no cross-process lock: a second
 * one would only add duplicate checks, and alerts are deduplicated in Redis.
 */
export const HEALTH_INTERVAL_MS = 60_000;
/** `/api/health/worker` treats the worker as down when the monitor has not ticked for this long. */
export const MONITOR_STALE_MS = 3 * 60_000;
const CHECK_TIMEOUT_MS = 2_000;
/** Dead-lettered jobs newer than this count as "recent" (alert); older ones only show on the page. */
const RECENT_FAILED_SEC = 10 * 60;

export const BACKUP_HEARTBEATS = {
  dump: "backup:dump",
  restoreDrill: "backup:restore-drill",
  base: "backup:base",
  // Written by infra/host/moz-backup when a run fails (health.backup alerts while newer than the success).
  dumpFailed: "backup:dump-failed",
  restoreDrillFailed: "backup:restore-drill-failed",
  baseFailed: "backup:base-failed",
  // Measurements (job_heartbeats.value, 0017): bytes in B2 and the key's expiry (epoch seconds, 0 = none).
  storage: "backup:storage",
  keyExpiry: "backup:key-expiry",
} as const;

/**
 * Written by infra/host/moz-origin-firewall's daily refresh (0018); health.origin_firewall.
 */
export const HOST_HEARTBEATS = {
  originFirewall: "host:origin-firewall",
  originFirewallFailed: "host:origin-firewall-failed",
} as const;

/** Written by the synthetic checks (scripts/synthetic-check.ts, P5-12 step D; value = total ms); health.synthetic. */
export const SYNTHETIC_HEARTBEATS = {
  ok: "synthetic:check",
  failed: "synthetic:check-failed",
} as const;

/** Written by the demo sign-in check (scripts/demo-signin-check.ts; value = total ms); health.demo_signin. */
export const DEMO_SIGNIN_HEARTBEATS = {
  ok: "demo:signin-check",
  failed: "demo:signin-check-failed",
} as const;

/**
 * The archive-off lever (P0-15 D2, RUNBOOK §6): a root-owned file on a read-only mount (`/etc/moz/<env>/backup-lever`
 * on the host). While it exists the Postgres wrapper skips WAL archiving, so health.backup alerts.
 */
export const ARCHIVE_OFF_FILE = "/run/moz/backup-lever/archive-off";

async function leverPresent(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (err) {
    // Anything but "not there" counts as set: skipped archiving looks fresh, so an unreadable lever must alert.
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const SCOPE = systemScope("health monitor: job bookkeeping, outbox age and database size");

export const monitorKey = (): string => `${env().REDIS_KEY_PREFIX}health:monitor`;

type Timed<T> = { ok: true; ms: number; value: T } | { ok: false; ms: number };

async function timed<T>(run: () => Promise<T>, timeoutMs = CHECK_TIMEOUT_MS): Promise<Timed<T>> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("timeout"));
        }, timeoutMs);
      }),
    ]);
    return { ok: true, ms: Math.round(performance.now() - start), value };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(timer);
  }
}

const valueOr = <T, D>(t: Timed<T>, fallback: D): T | D => (t.ok ? t.value : fallback);

/** Per-queue counts and the oldest ready job's wait; also the `queue-lag` CLI's reading (P2-16 load smoke). */
export async function queueStats(now: Date): Promise<HealthSnapshot["queues"]> {
  return Promise.all(
    QUEUE_NAMES.map(async (name) => {
      const queue = getQueue(name);
      const [counts, oldest] = await Promise.all([
        queue.getJobCounts("wait", "active", "delayed", "failed", "prioritized"),
        queue.getJobs(["wait", "prioritized"], 0, 0, true),
      ]);
      const first = oldest[0];
      const readyAt = first ? first.timestamp + (first.opts.delay ?? 0) : now.getTime();
      return {
        name,
        waiting: (counts.wait ?? 0) + (counts.prioritized ?? 0),
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        lagSec: Math.max(0, Math.floor((now.getTime() - readyAt) / 1000)),
      };
    }),
  );
}

async function diskUsedPct(path: string): Promise<number | null> {
  const s = await statfs(path);
  const used = s.blocks - s.bfree;
  const total = used + s.bavail;
  return total > 0 ? (used / total) * 100 : null;
}

export type MonitorDeps = {
  redis?: () => Redis;
  cache?: () => Redis;
  alerter?: Alerter;
  now?: () => Date;
  /** Tests point this at a temporary file. */
  archiveOffFile?: string;
};

export async function collectHealth(deps: MonitorDeps = {}): Promise<HealthSnapshot> {
  const redis = deps.redis ?? limiterRedis;
  const cache = deps.cache ?? cacheRedis;
  const now = (deps.now ?? (() => new Date()))();
  const e = env();

  const [db, redisPing, cachePing] = await Promise.all([
    timed(() => databaseSizeBytes(SCOPE)),
    timed(() => redis().ping()),
    timed(() => cache().ping()),
  ]);
  const [partitions, auditPartitions, sse, redisInfo] = await Promise.all([
    db.ok
      ? timed(() => notificationMonthsAhead(SCOPE))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    db.ok
      ? timed(() => partitionMonthsAhead(SCOPE, "audit_logs"))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    cachePing.ok
      ? timed(() => realtimeConnections(cache()))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    // P2-16 K: redis-queue's used_memory against its maxmemory (health.redis_memory). The ACL allows `info`.
    redisPing.ok
      ? timed(() => redis().info("memory"))
      : Promise.resolve({ ok: false as const, ms: 0 }),
  ]);
  const [beats, archiver, lever, failed, outbox, queues, usage, disk] = await Promise.all([
    db.ok ? timed(() => heartbeats(SCOPE)) : Promise.resolve({ ok: false as const, ms: 0 }),
    db.ok && e.BACKUPS_ENABLED
      ? timed(() => archiverStatus(SCOPE))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    timed(() => leverPresent(deps.archiveOffFile ?? ARCHIVE_OFF_FILE)),
    db.ok
      ? timed(() => failedJobStats(SCOPE, RECENT_FAILED_SEC))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    db.ok ? timed(() => staleOutbox(SCOPE, 0)) : Promise.resolve({ ok: false as const, ms: 0 }),
    redisPing.ok ? timed(() => queueStats(now)) : Promise.resolve({ ok: false as const, ms: 0 }),
    redisPing.ok
      ? timed(() => readUsage(now, redis()))
      : Promise.resolve({ ok: false as const, ms: 0 }),
    timed(() => diskUsedPct(e.DISK_PATH)),
  ]);
  const beat = (name: string): string | null =>
    valueOr(beats, null)?.get(name)?.lastRunAt.toISOString() ?? null;
  const measured = (name: string): number | null => valueOr(beats, null)?.get(name)?.value ?? null;
  const archiverValue = valueOr(archiver, null);
  const keyExpiry = measured(BACKUP_HEARTBEATS.keyExpiry);
  const outboxValue = valueOr(outbox, null);
  const failedValue = valueOr(failed, null);
  const usageValue = valueOr(usage, null);
  const redisMemory = redisInfo.ok
    ? parseRedisMemory(redisInfo.value)
    : { usedMemoryBytes: null, maxMemoryBytes: null };

  return {
    takenAt: now.toISOString(),
    db: { ok: db.ok, ms: db.ms, sizeBytes: valueOr(db, null) },
    redis: { ok: redisPing.ok, ms: redisPing.ms, ...redisMemory },
    cache: { ok: cachePing.ok, ms: cachePing.ms },
    scheduler: { lastRunAt: beat(HEARTBEAT_NAME), uptimeSec: Math.floor(process.uptime()) },
    queues: valueOr(queues, []),
    outbox: {
      pending: outboxValue?.count ?? null,
      oldestAgeSec: outboxValue?.oldestAgeSec ?? null,
    },
    failedJobs: {
      unresolved: failedValue?.unresolved ?? null,
      recent: failedValue?.recent ?? null,
    },
    disk: { path: e.DISK_PATH, usedPct: valueOr(disk, null) },
    backups: {
      enabled: e.BACKUPS_ENABLED,
      lastDumpAt: beat(BACKUP_HEARTBEATS.dump),
      lastWalAt: archiverValue?.lastArchivedAt?.toISOString() ?? null,
      lastWalFailedAt: archiverValue?.lastFailedAt?.toISOString() ?? null,
      lastRestoreDrillAt: beat(BACKUP_HEARTBEATS.restoreDrill),
      lastDumpFailedAt: beat(BACKUP_HEARTBEATS.dumpFailed),
      lastRestoreDrillFailedAt: beat(BACKUP_HEARTBEATS.restoreDrillFailed),
      lastBaseAt: beat(BACKUP_HEARTBEATS.base),
      lastBaseFailedAt: beat(BACKUP_HEARTBEATS.baseFailed),
      archiveOff: valueOr(lever, null),
      storageBytes: measured(BACKUP_HEARTBEATS.storage),
      storageBudgetBytes:
        e.APP_ENV === "production"
          ? BACKUP_STORAGE_BUDGET_BYTES.production
          : BACKUP_STORAGE_BUDGET_BYTES.staging,
      // 0 = the key never expires.
      keyExpiresAt: keyExpiry ? new Date(keyExpiry * 1000).toISOString() : null,
    },
    originFirewall: {
      enabled: e.ORIGIN_FIREWALL_ENABLED,
      lastOkAt: beat(HOST_HEARTBEATS.originFirewall),
      lastFailedAt: beat(HOST_HEARTBEATS.originFirewallFailed),
    },
    synthetic: {
      enabled: e.SYNTHETIC_ENABLED,
      lastOkAt: beat(SYNTHETIC_HEARTBEATS.ok),
      lastFailedAt: beat(SYNTHETIC_HEARTBEATS.failed),
    },
    demoSignIn: {
      lastOkAt: beat(DEMO_SIGNIN_HEARTBEATS.ok),
      lastFailedAt: beat(DEMO_SIGNIN_HEARTBEATS.failed),
    },
    email: { sentToday: usageValue?.emailToday ?? null, cap: e.EMAIL_DAILY_CAP },
    emailResend: { sent: usageValue?.resendToday ?? null, cap: e.EMAIL_RESEND_DAILY_CAP },
    emailMonth: { sent: usageValue?.emailMonth ?? null, cap: e.EMAIL_MONTHLY_CAP },
    sentry: { sentThisMonth: usageValue?.sentryMonth ?? null, quota: e.SENTRY_MONTHLY_QUOTA },
    providers: {
      r2: {
        checkedAt: beat(PROVIDER_HEARTBEATS.r2Storage),
        storageBytes: measured(PROVIDER_HEARTBEATS.r2Storage),
        storageCap: R2_FREE.storageBytes,
        classA: measured(PROVIDER_HEARTBEATS.r2ClassA),
        classACap: R2_FREE.classA,
        classB: measured(PROVIDER_HEARTBEATS.r2ClassB),
        classBCap: R2_FREE.classB,
      },
      uptime: {
        checkedAt: beat(PROVIDER_HEARTBEATS.uptimeMonitors),
        monitors: measured(PROVIDER_HEARTBEATS.uptimeMonitors),
        cap: UPTIMEROBOT_FREE_MONITORS,
      },
    },
    sse: { connections: valueOr(sse, null) },
    partitions: {
      notificationsMonthsAhead: valueOr(partitions, null),
      auditMonthsAhead: valueOr(auditPartitions, null),
    },
    sweeps: SWEEP_NAMES.map((name) => ({
      name,
      lastRunAt: beat(sweepHeartbeat(name)),
      lastRunMs: measured(sweepHeartbeat(name)),
    })),
  };
}

/**
 * A session found this soon after the switch went off is an ordinary switch-off or expiry that this tick got to first.
 * Half a minute over the tick's own interval, so a late tick raises nothing either.
 */
const REVIEW_JUST_CLOSED_MS = HEALTH_INTERVAL_MS + 30_000;

/** W7 (C-327): switched off or run out → every review session goes; on → those past 2 hours. */
async function endReviewSessions(
  now: Date,
): Promise<{ ended: number; closed: boolean; justClosed: boolean }> {
  const state = await reviewSwitch(now.getTime());
  if (state.on) {
    const before = new Date(now.getTime() - REVIEW_SESSION_MAX_MS);
    return {
      ended: await deleteReviewSessionsUpTo(SCOPE, before),
      closed: false,
      justClosed: false,
    };
  }
  return {
    ended: await deleteUserSessions(SCOPE, REVIEW_USER_ID),
    closed: true,
    justClosed:
      state.since !== null && now.getTime() - state.since.getTime() <= REVIEW_JUST_CLOSED_MS,
  };
}

/** W7 part 3b (C-327): on → the review account's dated content is kept current; off → what a reviewer left goes. */
async function keepReviewContent(): Promise<void> {
  if (await reviewSwitchOn()) return refreshReviewContent(SCOPE);
  const rows = await cleanReviewContent(SCOPE);
  if (rows > 0) log().info({ rows }, "what the Play reviewers left deleted");
}

/** One monitor run. Never throws: a failing step is logged and the rest still runs. */
export async function healthTick(deps: MonitorDeps = {}): Promise<{
  snapshot: HealthSnapshot;
  raised: Array<{ kind: string; result: RaiseResult }>;
}> {
  const alerter = deps.alerter ?? sharedAlerter();
  const redis = deps.redis ?? limiterRedis;
  const snapshot = await collectHealth(deps);
  const alerts = evaluateHealth(snapshot, new Date(snapshot.takenAt));
  const raised: Array<{ kind: string; result: RaiseResult }> = [];
  for (const alert of alerts) {
    log().warn(
      { alert: alert.kind, category: "ops", ...alert.detail },
      `health alert: ${alert.kind}`,
    );
    raised.push({ kind: alert.kind, result: await alerter.raise(alert) });
  }
  await alerter.flush().catch((err: unknown) => {
    log().error({ err }, "alert flush failed");
  });
  if (snapshot.db.ok) {
    await writeOpsSnapshot(SCOPE, new Date(snapshot.takenAt), snapshot).catch((err: unknown) => {
      log().error({ err }, "health snapshot not stored");
    });
    // P5-12 step D (design check M1): no synthetic-check session outlives 15 minutes, timer or not.
    await deleteStaleSyntheticSessions(SCOPE, new Date(snapshot.takenAt))
      .then((n) => {
        if (n > 0) log().warn({ sessions: n }, "stale synthetic-check sessions deleted");
      })
      .catch((err: unknown) => {
        log().error({ err }, "stale synthetic-check sessions not deleted");
      });
  }
  // Before the review steps: making their offer banner can take half a minute, and the monitor is alive all the same.
  if (snapshot.redis.ok) {
    await redis()
      .set(monitorKey(), snapshot.takenAt, "PX", MONITOR_STALE_MS)
      .catch((err: unknown) => {
        log().warn({ err }, "health monitor liveness not stored");
      });
  }
  if (snapshot.db.ok) {
    await endReviewSessions(new Date(snapshot.takenAt))
      .then(async ({ ended, closed, justClosed }) => {
        if (ended === 0) return;
        log().warn({ sessions: ended, closed }, "review sessions past their time deleted");
        // Switching off ends them itself, so one still here later is worth a look. Gone now: one alert, not one a minute.
        if (!closed || justClosed) return;
        const kind = "auth.review_session" as const;
        const result = await alerter.raise({
          kind,
          category: "security",
          detail: { sessions: ended },
        });
        raised.push({ kind, result });
      })
      .catch((err: unknown) => {
        log().error({ err }, "review sessions past their time not deleted");
      });
    await keepReviewContent().catch((err: unknown) => {
      log().error({ err }, "review content not kept");
    });
  }
  return { snapshot, raised };
}

/** Starts the minute timer (first run at once). Ticks never overlap; `stop` waits for a running one. */
export function startHealthMonitor(opts: { intervalMs?: number } & MonitorDeps = {}): {
  stop(): Promise<void>;
} {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const run = (): void => {
    if (running || stopped) return;
    running = healthTick(opts)
      .catch((err: unknown) => {
        log().error({ err }, "health tick failed");
      })
      .finally(() => {
        running = null;
      });
  };
  run();
  const timer = setInterval(run, opts.intervalMs ?? HEALTH_INTERVAL_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
