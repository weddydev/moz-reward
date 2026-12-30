import "server-only";
import { z } from "zod";
import { SWEEPS, type SweepName } from "./sweeps";
import type { Alert } from "./alerts";

/**
 * Health snapshot and alert thresholds (P0-13, ARCHITECTURE §10–§11). Pure: the worker's health monitor
 * collects a snapshot every minute (monitor.ts), evaluates it here and raises the alerts (deduplicated per kind,
 * alerts.ts); the admin System page shows the same snapshot. `null` = the value could not be read this tick
 * (its own check — db/redis — alerts instead), never a reason for a false alarm on its own.
 */
export type HealthSnapshot = {
  takenAt: string;
  db: { ok: boolean; ms: number; sizeBytes: number | null };
  /**
   * redis-queue. `usedMemoryBytes` / `maxMemoryBytes`: INFO memory's `used_memory` and `maxmemory` (P2-16 K;
   * 0 = no limit set); null when not read this tick.
   */
  redis: { ok: boolean; ms: number; usedMemoryBytes: number | null; maxMemoryBytes: number | null };
  /** redis-cache: fail-open by design (P0-18), shown but never an alert on its own. */
  cache: { ok: boolean; ms: number };
  /** `uptimeSec`: how long the monitoring worker has run (a fresh worker hasn't had its first heartbeat yet). */
  scheduler: { lastRunAt: string | null; uptimeSec: number };
  queues: Array<{
    name: string;
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    /** Age of the oldest job waiting to start, in seconds (0 when none waits). */
    lagSec: number;
  }>;
  outbox: { pending: number | null; oldestAgeSec: number | null };
  /** Dead-lettered jobs: still unresolved, and new since the previous tick's window (10 min). */
  failedJobs: { unresolved: number | null; recent: number | null };
  disk: { path: string; usedPct: number | null };
  /**
   * Written by the backup jobs (P0-15, infra/host/moz-backup) as job_heartbeats rows; checked only when
   * BACKUPS_ENABLED. The `...FailedAt` rows are written when a run fails: newer than the last success = alert now.
   * WAL archiving is read from Postgres itself (`pg_stat_archiver`), not from a heartbeat.
   */
  backups: {
    enabled: boolean;
    lastDumpAt: string | null;
    /** pg_stat_archiver.last_archived_time; `lastWalFailedAt` = last_failed_time. */
    lastWalAt: string | null;
    lastWalFailedAt: string | null;
    lastRestoreDrillAt: string | null;
    lastDumpFailedAt: string | null;
    lastRestoreDrillFailedAt: string | null;
    /** Weekly wal-g base backup (`backup:base` / `backup:base-failed`). */
    lastBaseAt: string | null;
    lastBaseFailedAt: string | null;
    /** The archive-off lever exists (WAL is not archived: point-in-time recovery has a gap). null = unknown. */
    archiveOff: boolean | null;
    /** Bytes this environment's prefix holds in the backup bucket (nightly `backup:storage`), and its budget. */
    storageBytes: number | null;
    storageBudgetBytes: number;
    /** Expiry of the backup encryption key (nightly `backup:key-expiry`); null = never expires or not known. */
    keyExpiresAt: string | null;
  };
  /**
   * The staging origin lock (P0-15 C1b, infra/host/moz-origin-firewall): its daily refresh writes
   * `host:origin-firewall`, or `host:origin-firewall-failed` (suspicious or stale range list, failed apply or
   * check). `certExpiresAt`: the staging origin certificate's expiry (`host:origin-cert-expiry`, recorded by
   * moz-deploy at each release); null = not known. Checked only when ORIGIN_FIREWALL_ENABLED.
   */
  originFirewall: {
    enabled: boolean;
    lastOkAt: string | null;
    lastFailedAt: string | null;
    certExpiresAt: string | null;
  };
  /**
   * P5-12 step D: the synthetic checks (scripts/synthetic-check.ts, a host timer every 10 min) write
   * `synthetic:check`, or `synthetic:check-failed` when a page failed. Checked only when SYNTHETIC_ENABLED.
   */
  synthetic: { enabled: boolean; lastOkAt: string | null; lastFailedAt: string | null };
  /**
   * The demo sign-in check (scripts/demo-signin-check.ts, C-38) writes `demo:signin-check`, or
   * `demo:signin-check-failed`. It runs at staging releases and demo resets only, so nothing recorded, or an old
   * pass, is normal.
   */
  demoSignIn: { lastOkAt: string | null; lastFailedAt: string | null };
  email: { sentToday: number | null; cap: number };
  /** P5-12: emails handed to a provider this UK calendar month vs Resend's free 3,000 (EMAIL_MONTHLY_CAP). */
  emailMonth: { sent: number | null; cap: number };
  sentry: { sentThisMonth: number | null; quota: number };
  /**
   * P5-12 step C2: provider usage read hourly by the `provider-usage` sweep (ops/provider-usage.ts) and recorded as
   * measured heartbeats. null = not checked (no token yet) or never read. `checkedAt`: when the reading was taken.
   */
  providers: {
    r2: {
      checkedAt: string | null;
      storageBytes: number | null;
      storageCap: number;
      classA: number | null;
      classACap: number;
      classB: number | null;
      classBCap: number;
    };
    uptime: { checkedAt: string | null; monitors: number | null; cap: number };
  };
  /** SSE connections (P1-10 adds the counter). */
  sse: { connections: number | null };
  /** P1-10 / P2-13: whole months after the current one with a notifications / audit_logs partition (null = unknown). */
  partitions: { notificationsMonthsAhead: number | null; auditMonthsAhead: number | null };
  /** P1-13 runtime alarms: each scheduled sweep's last successful run and how long it took (sweeps.ts). */
  sweeps: Array<{ name: string; lastRunAt: string | null; lastRunMs: number | null }>;
};

const n = z.number();
const nn = z.number().nullable();
const iso = z.string().nullable();
/** Validates a stored snapshot before the System page renders it (an old or malformed row can't crash it). */
export const healthSnapshotSchema: z.ZodType<HealthSnapshot> = z.object({
  takenAt: z.string(),
  db: z.object({ ok: z.boolean(), ms: n, sizeBytes: nn }),
  redis: z.object({
    ok: z.boolean(),
    ms: n,
    // Added in P2-16: snapshots stored before then have no such fields.
    usedMemoryBytes: nn.default(null),
    maxMemoryBytes: nn.default(null),
  }),
  cache: z.object({ ok: z.boolean(), ms: n }),
  scheduler: z.object({ lastRunAt: iso, uptimeSec: n }),
  queues: z.array(
    z.object({ name: z.string(), waiting: n, active: n, delayed: n, failed: n, lagSec: n }),
  ),
  outbox: z.object({ pending: nn, oldestAgeSec: nn }),
  failedJobs: z.object({ unresolved: nn, recent: nn }),
  disk: z.object({ path: z.string(), usedPct: nn }),
  backups: z.object({
    enabled: z.boolean(),
    lastDumpAt: iso,
    lastWalAt: iso,
    lastRestoreDrillAt: iso,
    // Added in P0-15 D1/D2: snapshots stored before then have no such fields.
    lastWalFailedAt: iso.default(null),
    lastDumpFailedAt: iso.default(null),
    lastRestoreDrillFailedAt: iso.default(null),
    lastBaseAt: iso.default(null),
    lastBaseFailedAt: iso.default(null),
    archiveOff: z.boolean().nullable().default(null),
    storageBytes: nn.default(null),
    storageBudgetBytes: n.default(0),
    keyExpiresAt: iso.default(null),
  }),
  // Added in P0-15 C1b: snapshots stored before then have no such field.
  originFirewall: z
    .object({
      enabled: z.boolean(),
      lastOkAt: iso,
      lastFailedAt: iso,
      // Added with 0019: snapshots stored before then have no such field.
      certExpiresAt: iso.default(null),
    })
    .default({ enabled: false, lastOkAt: null, lastFailedAt: null, certExpiresAt: null }),
  // Added in P5-12 step D: snapshots stored before then have no such field.
  synthetic: z
    .object({ enabled: z.boolean(), lastOkAt: iso, lastFailedAt: iso })
    .default({ enabled: false, lastOkAt: null, lastFailedAt: null }),
  // Added 31 Dec 2026: snapshots stored before then have no such field.
  demoSignIn: z
    .object({ lastOkAt: iso, lastFailedAt: iso })
    .default({ lastOkAt: null, lastFailedAt: null }),
  email: z.object({ sentToday: nn, cap: n }),
  // Added in P5-12: snapshots stored before then have no such field.
  emailMonth: z.object({ sent: nn, cap: n }).default({ sent: null, cap: 3000 }),
  sentry: z.object({ sentThisMonth: nn, quota: n }),
  // Added in P5-12: snapshots stored before then have no such field.
  providers: z
    .object({
      r2: z.object({
        checkedAt: iso,
        storageBytes: nn,
        storageCap: n,
        classA: nn,
        classACap: n,
        classB: nn,
        classBCap: n,
      }),
      uptime: z.object({ checkedAt: iso, monitors: nn, cap: n }),
    })
    .default({
      r2: {
        checkedAt: null,
        storageBytes: null,
        storageCap: 10_000_000_000,
        classA: null,
        classACap: 1_000_000,
        classB: null,
        classBCap: 10_000_000,
      },
      uptime: { checkedAt: null, monitors: null, cap: 50 },
    }),
  sse: z.object({ connections: nn }),
  // Added in P1-10: snapshots stored before then have no such field.
  partitions: z
    // auditMonthsAhead added in P2-13: snapshots stored before then have no such field.
    .object({ notificationsMonthsAhead: nn, auditMonthsAhead: nn.default(null) })
    .default({ notificationsMonthsAhead: null, auditMonthsAhead: null }),
  // Added in P1-13: snapshots stored before then have no such field.
  sweeps: z.array(z.object({ name: z.string(), lastRunAt: iso, lastRunMs: nn })).default([]),
});

export const THRESHOLDS = {
  queueLagSec: 60,
  /** ARCHITECTURE §4: monthly partitions exist at least this many months ahead. */
  partitionMonthsAhead: 2,
  outboxAgeSec: 120,
  schedulerStaleSec: 180,
  diskPct: 80,
  quotaPct: 70,
  /**
   * P2-16 K (FOLLOWUPS 40): redis-queue is `noeviction` (jobs and rate limits must never be evicted), so once full
   * it refuses writes: jobs, limits that fail closed and the mail counters stop. Warn well before.
   */
  redisMemoryPct: 70,
  dumpMaxHours: 26,
  walMaxMin: 10,
  drillMaxDays: 35,
  baseMaxDays: 8,
  keyExpiryWarnDays: 30,
  /** Daily timer (05:20 + up to 30 min) with room for one late run. */
  originFirewallMaxHours: 36,
  /** infra/host/moz-deploy ORIGIN_MIN_DAYS: the same 30 days (it refuses a certificate with less left). */
  originCertWarnDays: 30,
  /** Synthetic checks run every 10 min: three missed or failed runs in a row before the "stopped" alert. */
  syntheticMaxMin: 30,
} as const;

/**
 * Each environment's backup budget (RESOURCES.md): its share of the free 10 GB, B2's until H-102 and then R2's,
 * where the provider-usage check also watches the whole account.
 * health.backup alerts at THRESHOLDS.quotaPct of it.
 */
export const BACKUP_STORAGE_BUDGET_BYTES = {
  production: 8_000_000_000,
  staging: 2_000_000_000,
} as const;

const ageSec = (iso: string | null, now: Date): number | null =>
  iso === null ? null : Math.floor((now.getTime() - new Date(iso).getTime()) / 1000);

/** Seconds from now until an ISO time (negative once past); null when unknown. */
export const secondsUntil = (iso: string | null, now: Date): number | null =>
  iso === null ? null : Math.floor((new Date(iso).getTime() - now.getTime()) / 1000);

/** A failure heartbeat counts until a success newer than it is recorded. */
export const failedSinceSuccess = (failedAt: string | null, okAt: string | null): boolean =>
  failedAt !== null && (okAt === null || new Date(failedAt).getTime() > new Date(okAt).getTime());

const pct = (used: number | null, cap: number): number | null =>
  used === null || cap <= 0 ? null : (used / cap) * 100;

/**
 * R2 operations are counted per UTC calendar month: a reading taken last month says nothing about this one (the
 * first run of the month replaces it within the hour), so it is ignored rather than alerting on old totals.
 */
export const sameUtcMonth = (iso: string | null, now: Date): boolean => {
  if (iso === null) return false;
  const d = new Date(iso);
  return d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth();
};

/**
 * `used_memory` and `maxmemory` from a Redis `INFO memory` reply (P2-16 K); a field missing or not a whole
 * number is null. `maxmemory` 0 means no limit is set.
 */
export function parseRedisMemory(info: string): {
  usedMemoryBytes: number | null;
  maxMemoryBytes: number | null;
} {
  const field = (re: RegExp): number | null => {
    const m = re.exec(info);
    return m?.[1] === undefined ? null : Number(m[1]);
  };
  return {
    usedMemoryBytes: field(/^used_memory:(\d+)\s*$/m),
    maxMemoryBytes: field(/^maxmemory:(\d+)\s*$/m),
  };
}

/** redis-queue's memory use as a share of its `maxmemory`; null when unknown or no limit is set (0). */
export const redisMemoryPct = (r: HealthSnapshot["redis"]): number | null =>
  pct(r.usedMemoryBytes, r.maxMemoryBytes ?? 0);

export function evaluateHealth(s: HealthSnapshot, now: Date): Alert[] {
  const out: Alert[] = [];
  const ops = (kind: Alert["kind"], detail: Record<string, unknown>): void => {
    out.push({ kind, category: "ops", detail });
  };

  if (!s.db.ok) ops("health.db", { ms: s.db.ms });
  if (!s.redis.ok) ops("health.redis", { ms: s.redis.ms });
  const queueMemoryPct = redisMemoryPct(s.redis);
  if (queueMemoryPct !== null && queueMemoryPct >= THRESHOLDS.redisMemoryPct) {
    ops("health.redis_memory", {
      usedPct: Math.round(queueMemoryPct),
      usedMemoryBytes: s.redis.usedMemoryBytes,
      maxMemoryBytes: s.redis.maxMemoryBytes,
    });
  }

  const schedulerAge = ageSec(s.scheduler.lastRunAt, now);
  const pastGrace = s.scheduler.uptimeSec > THRESHOLDS.schedulerStaleSec;
  if (
    s.db.ok &&
    pastGrace &&
    (schedulerAge === null || schedulerAge > THRESHOLDS.schedulerStaleSec)
  ) {
    ops("health.scheduler", { lastRunAgeSec: schedulerAge });
  }

  const lagging = s.queues
    .filter((q) => q.lagSec > THRESHOLDS.queueLagSec)
    .sort((a, b) => b.lagSec - a.lagSec);
  const worst = lagging[0];
  if (worst) {
    ops("health.queue_lag", {
      queue: worst.name,
      lagSec: worst.lagSec,
      waiting: worst.waiting,
      ...(lagging.length > 1 ? { alsoLagging: lagging.slice(1).map((q) => q.name) } : {}),
    });
  }

  if (s.outbox.oldestAgeSec !== null && s.outbox.oldestAgeSec > THRESHOLDS.outboxAgeSec) {
    ops("outbox.stale", { count: s.outbox.pending, oldestAgeSec: s.outbox.oldestAgeSec });
  }

  // One alert naming every table short of months (a missing month fails every insert: no DEFAULT partition).
  const short = Object.fromEntries(
    (
      [
        ["notifications", s.partitions.notificationsMonthsAhead],
        ["audit_logs", s.partitions.auditMonthsAhead],
      ] as const
    ).filter(([, ahead]) => ahead !== null && ahead < THRESHOLDS.partitionMonthsAhead),
  );
  if (Object.keys(short).length > 0) ops("health.partitions", { monthsAhead: short });

  const late: Array<{ name: string; lastRunAgeSec: number | null }> = [];
  const slow: Array<{ name: string; lastRunMs: number }> = [];
  for (const sweep of s.sweeps) {
    if (!Object.hasOwn(SWEEPS, sweep.name)) continue;
    const def = SWEEPS[sweep.name as SweepName];
    const limit = def.everySec + def.graceSec;
    const age = ageSec(sweep.lastRunAt, now);
    // Never run: only once this worker has been up long enough to have run it (a fresh environment).
    if (s.db.ok && (age === null ? s.scheduler.uptimeSec > limit : age > limit)) {
      late.push({ name: sweep.name, lastRunAgeSec: age });
    }
    if (sweep.lastRunMs !== null && sweep.lastRunMs > def.maxRunSec * 1000) {
      slow.push({ name: sweep.name, lastRunMs: sweep.lastRunMs });
    }
  }
  if (late.length > 0 || slow.length > 0) ops("health.sweep", { late, slow });

  if ((s.failedJobs.recent ?? 0) > 0) {
    ops("health.failed_jobs", { recent: s.failedJobs.recent, unresolved: s.failedJobs.unresolved });
  }

  if (s.disk.usedPct !== null && s.disk.usedPct >= THRESHOLDS.diskPct) {
    ops("health.disk", { path: s.disk.path, usedPct: Math.round(s.disk.usedPct) });
  }

  if (s.backups.enabled) {
    const dump = ageSec(s.backups.lastDumpAt, now);
    const wal = ageSec(s.backups.lastWalAt, now);
    const drill = ageSec(s.backups.lastRestoreDrillAt, now);
    const dumpHours = dump === null ? null : Math.floor(dump / 3600);
    const walMin = wal === null ? null : Math.floor(wal / 60);
    const drillDays = drill === null ? null : Math.floor(drill / 86400);
    const base = ageSec(s.backups.lastBaseAt, now);
    const baseDays = base === null ? null : Math.floor(base / 86400);
    const dumpFailed = failedSinceSuccess(s.backups.lastDumpFailedAt, s.backups.lastDumpAt);
    const drillFailed = failedSinceSuccess(
      s.backups.lastRestoreDrillFailedAt,
      s.backups.lastRestoreDrillAt,
    );
    // pg_stat_archiver: a failure newer than the last success means archive_command is failing right now.
    const walFailing = failedSinceSuccess(s.backups.lastWalFailedAt, s.backups.lastWalAt);
    const baseFailed = failedSinceSuccess(s.backups.lastBaseFailedAt, s.backups.lastBaseAt);
    const archiveOff = s.backups.archiveOff === true;
    const storagePct = pct(s.backups.storageBytes, s.backups.storageBudgetBytes);
    const storageFull = storagePct !== null && storagePct >= THRESHOLDS.quotaPct;
    const keyLeftSec =
      s.backups.keyExpiresAt === null
        ? null
        : Math.floor((new Date(s.backups.keyExpiresAt).getTime() - now.getTime()) / 1000);
    const keyExpiring = keyLeftSec !== null && keyLeftSec < THRESHOLDS.keyExpiryWarnDays * 86400;
    if (
      dumpFailed ||
      drillFailed ||
      walFailing ||
      baseFailed ||
      archiveOff ||
      storageFull ||
      keyExpiring ||
      dump === null ||
      dump > THRESHOLDS.dumpMaxHours * 3600 ||
      wal === null ||
      wal > THRESHOLDS.walMaxMin * 60 ||
      base === null ||
      base > THRESHOLDS.baseMaxDays * 86400 ||
      drill === null ||
      drill > THRESHOLDS.drillMaxDays * 86400
    ) {
      ops("health.backup", {
        dumpAgeHours: dumpHours,
        walAgeMin: walMin,
        baseAgeDays: baseDays,
        drillAgeDays: drillDays,
        dumpFailed,
        drillFailed,
        walFailing,
        baseFailed,
        archiveOff,
        storagePct: storagePct === null ? null : Math.round(storagePct),
        keyExpiresInDays: keyLeftSec === null ? null : Math.floor(keyLeftSec / 86400),
      });
    }
  }

  if (s.originFirewall.enabled) {
    const okAge = ageSec(s.originFirewall.lastOkAt, now);
    const failed = failedSinceSuccess(s.originFirewall.lastFailedAt, s.originFirewall.lastOkAt);
    const certLeftSec = secondsUntil(s.originFirewall.certExpiresAt, now);
    const certExpiring =
      certLeftSec !== null && certLeftSec < THRESHOLDS.originCertWarnDays * 86400;
    if (
      failed ||
      certExpiring ||
      okAge === null ||
      okAge > THRESHOLDS.originFirewallMaxHours * 3600
    ) {
      ops("health.origin_firewall", {
        lastRefreshAgeHours: okAge === null ? null : Math.floor(okAge / 3600),
        failed,
        certExpiresInDays: certLeftSec === null ? null : Math.floor(certLeftSec / 86400),
      });
    }
  }

  if (s.synthetic.enabled) {
    const okAge = ageSec(s.synthetic.lastOkAt, now);
    const failed = failedSinceSuccess(s.synthetic.lastFailedAt, s.synthetic.lastOkAt);
    if (failed || okAge === null || okAge > THRESHOLDS.syntheticMaxMin * 60) {
      ops("health.synthetic", {
        lastOkAgeMin: okAge === null ? null : Math.floor(okAge / 60),
        failed,
      });
    }
  }

  // No "too old" rule: it runs with a release or a demo reset, not on a clock.
  if (failedSinceSuccess(s.demoSignIn.lastFailedAt, s.demoSignIn.lastOkAt)) {
    const okAge = ageSec(s.demoSignIn.lastOkAt, now);
    ops("health.demo_signin", { lastOkAgeHours: okAge === null ? null : Math.floor(okAge / 3600) });
  }

  const emailPct = pct(s.email.sentToday, s.email.cap);
  if (emailPct !== null && emailPct >= THRESHOLDS.quotaPct) {
    ops("quota.email", { sentToday: s.email.sentToday, cap: s.email.cap });
  }
  const emailMonthPct = pct(s.emailMonth.sent, s.emailMonth.cap);
  if (emailMonthPct !== null && emailMonthPct >= THRESHOLDS.quotaPct) {
    ops("quota.email_month", { sentThisMonth: s.emailMonth.sent, cap: s.emailMonth.cap });
  }
  const sentryPct = pct(s.sentry.sentThisMonth, s.sentry.quota);
  if (sentryPct !== null && sentryPct >= THRESHOLDS.quotaPct) {
    ops("quota.sentry", { sentThisMonth: s.sentry.sentThisMonth, quota: s.sentry.quota });
  }

  const r2 = s.providers.r2;
  const r2StoragePct = pct(r2.storageBytes, r2.storageCap);
  if (r2StoragePct !== null && r2StoragePct >= THRESHOLDS.quotaPct) {
    ops("quota.r2_storage", {
      storageBytes: r2.storageBytes,
      cap: r2.storageCap,
      usedPct: Math.round(r2StoragePct),
    });
  }
  if (sameUtcMonth(r2.checkedAt, now)) {
    const classAPct = pct(r2.classA, r2.classACap);
    const classBPct = pct(r2.classB, r2.classBCap);
    const aOver = classAPct !== null && classAPct >= THRESHOLDS.quotaPct;
    const bOver = classBPct !== null && classBPct >= THRESHOLDS.quotaPct;
    if (aOver || bOver) {
      ops("quota.r2_ops", {
        classA: r2.classA,
        classACap: r2.classACap,
        classB: r2.classB,
        classBCap: r2.classBCap,
      });
    }
  }
  const uptimePct = pct(s.providers.uptime.monitors, s.providers.uptime.cap);
  if (uptimePct !== null && uptimePct >= THRESHOLDS.quotaPct) {
    ops("quota.uptime_monitors", {
      monitors: s.providers.uptime.monitors,
      cap: s.providers.uptime.cap,
    });
  }
  return out;
}
