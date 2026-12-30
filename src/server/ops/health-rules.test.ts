import { describe, expect, it } from "vitest";
import {
  evaluateHealth,
  type HealthSnapshot,
  healthSnapshotSchema,
  parseRedisMemory,
  THRESHOLDS,
} from "./health-rules";

const NOW = new Date("2026-11-10T12:00:00Z");
const ago = (sec: number): string => new Date(NOW.getTime() - sec * 1000).toISOString();

function healthy(): HealthSnapshot {
  return {
    takenAt: NOW.toISOString(),
    db: { ok: true, ms: 3, sizeBytes: 50_000_000 },
    redis: { ok: true, ms: 1, usedMemoryBytes: null, maxMemoryBytes: null },
    cache: { ok: true, ms: 1 },
    scheduler: { lastRunAt: ago(30), uptimeSec: 3600 },
    queues: [{ name: "email", waiting: 0, active: 0, delayed: 0, failed: 0, lagSec: 0 }],
    outbox: { pending: 0, oldestAgeSec: 0 },
    failedJobs: { unresolved: 0, recent: 0 },
    partitions: { notificationsMonthsAhead: 3, auditMonthsAhead: 3 },
    disk: { path: "/", usedPct: 41 },
    backups: {
      enabled: false,
      lastDumpAt: null,
      lastWalAt: null,
      lastWalFailedAt: null,
      lastRestoreDrillAt: null,
      lastDumpFailedAt: null,
      lastRestoreDrillFailedAt: null,
      lastBaseAt: null,
      lastBaseFailedAt: null,
      archiveOff: null,
      storageBytes: null,
      storageBudgetBytes: 2_000_000_000,
      keyExpiresAt: null,
    },
    originFirewall: { enabled: false, lastOkAt: null, lastFailedAt: null, certExpiresAt: null },
    synthetic: { enabled: false, lastOkAt: null, lastFailedAt: null },
    demoSignIn: { lastOkAt: null, lastFailedAt: null },
    email: { sentToday: 10, cap: 400 },
    emailMonth: { sent: 100, cap: 3000 },
    sentry: { sentThisMonth: 100, quota: 5000 },
    providers: {
      r2: {
        checkedAt: ago(1800),
        storageBytes: 1_000_000_000,
        storageCap: 10_000_000_000,
        classA: 10_000,
        classACap: 1_000_000,
        classB: 50_000,
        classBCap: 10_000_000,
      },
      uptime: { checkedAt: ago(1800), monitors: 6, cap: 50 },
    },
    sse: { connections: null },
    sweeps: [
      { name: "points-expiry", lastRunAt: ago(5 * 3600), lastRunMs: 1_200 },
      { name: "requests-expire", lastRunAt: ago(120), lastRunMs: 40 },
      { name: "requests-remind", lastRunAt: ago(120), lastRunMs: 30 },
    ],
  };
}

const kinds = (s: HealthSnapshot): string[] => evaluateHealth(s, NOW).map((a) => a.kind);

describe("[P0-13] health thresholds (ARCHITECTURE §11)", () => {
  it("a healthy system raises nothing", () => {
    expect(kinds(healthy())).toEqual([]);
  });

  it("database or Redis down", () => {
    const s = healthy();
    s.db = { ok: false, ms: 1500, sizeBytes: null };
    s.redis = { ok: false, ms: 750, usedMemoryBytes: null, maxMemoryBytes: null };
    expect(kinds(s)).toEqual(["health.db", "health.redis"]);
  });

  it("queue lag above 60 s names the queue; exactly 60 s does not alert", () => {
    const s = healthy();
    s.queues = [
      {
        name: "email",
        waiting: 3,
        active: 0,
        delayed: 0,
        failed: 0,
        lagSec: THRESHOLDS.queueLagSec,
      },
      { name: "notifications", waiting: 9, active: 1, delayed: 0, failed: 0, lagSec: 61 },
    ];
    const alerts = evaluateHealth(s, NOW);
    expect(alerts).toEqual([
      expect.objectContaining({
        kind: "health.queue_lag",
        detail: { queue: "notifications", lagSec: 61, waiting: 9 },
      }),
    ]);
  });

  it("outbox rows waiting more than 2 min raise outbox.stale (same kind as the sweep: deduplicated together)", () => {
    const s = healthy();
    s.outbox = { pending: 4, oldestAgeSec: 121 };
    expect(kinds(s)).toEqual(["outbox.stale"]);
    s.outbox = { pending: 4, oldestAgeSec: 120 };
    expect(kinds(s)).toEqual([]);
  });

  it("the scheduler is stale after 3 min without a heartbeat, or never ran", () => {
    const s = healthy();
    s.scheduler = { lastRunAt: ago(181), uptimeSec: 3600 };
    expect(kinds(s)).toEqual(["health.scheduler"]);
    s.scheduler = { lastRunAt: null, uptimeSec: 3600 };
    expect(kinds(s)).toEqual(["health.scheduler"]);
  });

  it("a worker that just started gets 3 min before a missing heartbeat alerts (no false alarm on every deploy)", () => {
    const s = healthy();
    s.scheduler = { lastRunAt: null, uptimeSec: 5 };
    expect(kinds(s)).toEqual([]);
    s.scheduler = { lastRunAt: null, uptimeSec: 181 };
    expect(kinds(s)).toEqual(["health.scheduler"]);
  });

  it("new dead-lettered jobs alert; old unresolved ones alone do not", () => {
    const s = healthy();
    s.failedJobs = { unresolved: 7, recent: 0 };
    expect(kinds(s)).toEqual([]);
    s.failedJobs = { unresolved: 8, recent: 1 };
    expect(kinds(s)).toEqual(["health.failed_jobs"]);
  });

  it("disk at 80% or more", () => {
    const s = healthy();
    s.disk = { path: "/", usedPct: 79.9 };
    expect(kinds(s)).toEqual([]);
    s.disk = { path: "/", usedPct: 80 };
    expect(kinds(s)).toEqual(["health.disk"]);
  });

  it("free-tier quotas at 70% (email per day, Sentry per month)", () => {
    const s = healthy();
    s.email = { sentToday: 279, cap: 400 };
    s.sentry = { sentThisMonth: 3499, quota: 5000 };
    expect(kinds(s)).toEqual([]);
    s.email = { sentToday: 280, cap: 400 };
    s.sentry = { sentThisMonth: 3500, quota: 5000 };
    expect(kinds(s)).toEqual(["quota.email", "quota.sentry"]);
  });

  it("[P5-12] email per month (Resend's 3,000) at exactly 70%; unknown never alerts", () => {
    const s = healthy();
    s.emailMonth = { sent: 2099, cap: 3000 };
    expect(kinds(s)).toEqual([]);
    s.emailMonth = { sent: 2100, cap: 3000 };
    expect(kinds(s)).toEqual(["quota.email_month"]);
    s.emailMonth = { sent: null, cap: 3000 };
    expect(kinds(s)).toEqual([]);
  });

  it("[P5-12] R2 storage alerts at exactly 70% of the free 10 GB, not one byte below", () => {
    const s = healthy();
    s.providers.r2.storageBytes = 6_999_999_999;
    expect(kinds(s)).toEqual([]);
    s.providers.r2.storageBytes = 7_000_000_000;
    expect(kinds(s)).toEqual(["quota.r2_storage"]);
    s.providers.r2.storageBytes = null;
    expect(kinds(s)).toEqual([]);
  });

  it("[P5-12] R2 operations alert at exactly 70% of either class this month", () => {
    const s = healthy();
    s.providers.r2.classA = 699_999;
    expect(kinds(s)).toEqual([]);
    s.providers.r2.classA = 700_000;
    expect(kinds(s)).toEqual(["quota.r2_ops"]);
    s.providers.r2.classA = 10;
    s.providers.r2.classB = 7_000_000;
    expect(evaluateHealth(s, NOW)).toEqual([
      expect.objectContaining({
        kind: "quota.r2_ops",
        detail: { classA: 10, classACap: 1_000_000, classB: 7_000_000, classBCap: 10_000_000 },
      }),
    ]);
  });

  it("[P5-12] an operations reading from last month is ignored (the totals restart on the 1st, UTC)", () => {
    const s = healthy();
    s.providers.r2.classA = 900_000;
    s.providers.r2.checkedAt = "2026-10-31T23:30:00Z";
    expect(kinds(s)).toEqual([]);
    s.providers.r2.checkedAt = "2026-11-01T00:17:00Z";
    expect(kinds(s)).toEqual(["quota.r2_ops"]);
    s.providers.r2.checkedAt = null;
    expect(kinds(s)).toEqual([]);
  });

  it("[P5-12] UptimeRobot monitors alert at exactly 70% of 50 (35)", () => {
    const s = healthy();
    s.providers.uptime.monitors = 34;
    expect(kinds(s)).toEqual([]);
    s.providers.uptime.monitors = 35;
    expect(kinds(s)).toEqual(["quota.uptime_monitors"]);
    s.providers.uptime.monitors = null;
    expect(kinds(s)).toEqual([]);
  });

  it("[P5-12] a snapshot stored before the provider readings parses as not checked", () => {
    const { providers: _drop, ...old } = healthy();
    const parsed = healthSnapshotSchema.parse(old);
    expect(parsed.providers.r2).toMatchObject({
      checkedAt: null,
      storageBytes: null,
      classA: null,
    });
    expect(parsed.providers.uptime).toEqual({ checkedAt: null, monitors: null, cap: 50 });
  });

  it("[P5-12] a snapshot stored before the monthly counter still parses (cap default, count unknown)", () => {
    const { emailMonth: _drop, ...old } = healthy();
    const parsed = healthSnapshotSchema.parse(old);
    expect(parsed.emailMonth).toEqual({ sent: null, cap: 3000 });
  });

  /** Every backup check fresh and passing (enabled). */
  const okBackups = (): HealthSnapshot["backups"] => ({
    enabled: true,
    lastDumpAt: ago(3600),
    lastWalAt: ago(60),
    lastWalFailedAt: null,
    lastRestoreDrillAt: ago(86400),
    lastDumpFailedAt: null,
    lastRestoreDrillFailedAt: null,
    lastBaseAt: ago(2 * 86400),
    lastBaseFailedAt: null,
    archiveOff: false,
    storageBytes: 500_000_000,
    storageBudgetBytes: 2_000_000_000,
    keyExpiresAt: null,
  });
  const backupAlert = (
    b: Partial<HealthSnapshot["backups"]>,
  ): Record<string, unknown> | undefined => {
    const s = healthy();
    s.backups = { ...okBackups(), ...b };
    return evaluateHealth(s, NOW).find((a) => a.kind === "health.backup")?.detail;
  };

  it("backups are checked only once enabled (P0-15): dump > 26 h, WAL > 10 min, drill > 35 days, or missing", () => {
    const s = healthy();
    expect(kinds(s)).toEqual([]); // not enabled yet: nothing to check
    expect(
      backupAlert({
        lastDumpAt: ago(25 * 3600),
        lastWalAt: ago(9 * 60),
        lastRestoreDrillAt: ago(30 * 86400),
        lastBaseAt: ago(7 * 86400),
      }),
    ).toBeUndefined();
    expect(
      backupAlert({
        lastDumpAt: ago(27 * 3600),
        lastWalAt: null,
        lastRestoreDrillAt: ago(36 * 86400),
      }),
    ).toEqual({
      dumpAgeHours: 27,
      walAgeMin: null,
      baseAgeDays: 2,
      drillAgeDays: 36,
      dumpFailed: false,
      drillFailed: false,
      walFailing: false,
      baseFailed: false,
      archiveOff: false,
      storagePct: 25,
      keyExpiresInDays: null,
    });
  });

  it("[P0-15] a failed dump or drill newer than the last success alerts at once, whatever the ages", () => {
    // A failure older than the success it was followed by is history, not an alert.
    expect(
      backupAlert({ lastDumpFailedAt: ago(2 * 86400), lastRestoreDrillFailedAt: ago(3 * 86400) }),
    ).toBeUndefined();
    expect(backupAlert({ lastDumpFailedAt: ago(60) })).toMatchObject({
      dumpFailed: true,
      drillFailed: false,
    });
    // A drill that has never passed but has failed: the failure alerts (not only the 35-day age).
    expect(
      backupAlert({ lastRestoreDrillAt: null, lastRestoreDrillFailedAt: ago(60) }),
    ).toMatchObject({ dumpFailed: false, drillFailed: true });

    // Not enabled (staging before D4): failures are not alerted either.
    const s = healthy();
    s.backups = { ...okBackups(), lastDumpFailedAt: ago(60), enabled: false };
    expect(kinds(s)).toEqual([]);
  });

  it("[P0-15] WAL: pg_stat_archiver failing (last failure newer than last success) alerts even when the last archive is recent", () => {
    expect(backupAlert({ lastWalFailedAt: ago(120), lastWalAt: ago(180) })).toMatchObject({
      walFailing: true,
      walAgeMin: 3,
    });
    // An old failure followed by successes is not an alert.
    expect(backupAlert({ lastWalFailedAt: ago(3600), lastWalAt: ago(30) })).toBeUndefined();
    // Never archived (archive_mode off or archiving never succeeded) = failing.
    expect(backupAlert({ lastWalAt: null })).toMatchObject({ walAgeMin: null });
    expect(backupAlert({ lastWalAt: ago(11 * 60) })).toMatchObject({ walAgeMin: 11 });
  });

  it("[P0-15] the archive-off lever alerts for as long as it exists; unknown lever state alone does not", () => {
    expect(backupAlert({ archiveOff: true })).toMatchObject({ archiveOff: true });
    expect(backupAlert({ archiveOff: null })).toBeUndefined();
  });

  it("[P0-15] base backup: older than 8 days, missing, or failed since the last success alerts", () => {
    expect(backupAlert({ lastBaseAt: ago(8 * 86400 - 60) })).toBeUndefined();
    expect(backupAlert({ lastBaseAt: ago(8 * 86400 + 60) })).toMatchObject({ baseAgeDays: 8 });
    expect(backupAlert({ lastBaseAt: null })).toMatchObject({ baseAgeDays: null });
    expect(backupAlert({ lastBaseFailedAt: ago(60) })).toMatchObject({ baseFailed: true });
    expect(backupAlert({ lastBaseFailedAt: ago(3 * 86400) })).toBeUndefined();
  });

  it("[P0-15] storage alerts at 70% of the environment's B2 budget; unknown storage does not", () => {
    expect(backupAlert({ storageBytes: 1_399_999_999 })).toBeUndefined();
    expect(backupAlert({ storageBytes: 1_400_000_000 })).toMatchObject({ storagePct: 70 });
    expect(backupAlert({ storageBytes: null })).toBeUndefined();
    // A missing budget (snapshot stored before D2) never divides by zero into an alert.
    expect(backupAlert({ storageBytes: 1_400_000_000, storageBudgetBytes: 0 })).toBeUndefined();
  });

  it("[P0-15] the backup key alerts 30 days before it expires (and once expired); no expiry = no alert", () => {
    const inDays = (d: number): string => new Date(NOW.getTime() + d * 86400_000).toISOString();
    expect(backupAlert({ keyExpiresAt: inDays(31) })).toBeUndefined();
    expect(backupAlert({ keyExpiresAt: inDays(29) })).toMatchObject({ keyExpiresInDays: 29 });
    expect(backupAlert({ keyExpiresAt: inDays(-1) })).toMatchObject({ keyExpiresInDays: -1 });
    expect(backupAlert({ keyExpiresAt: null })).toBeUndefined();
  });

  it("[P0-15] a snapshot stored before the D1/D2 fields existed still parses (new fields read as none)", () => {
    const old = JSON.parse(JSON.stringify(healthy())) as Record<string, unknown>;
    old.backups = { enabled: true, lastDumpAt: null, lastWalAt: null, lastRestoreDrillAt: null };
    const parsed = healthSnapshotSchema.parse(old);
    expect(parsed.backups).toMatchObject({
      lastDumpFailedAt: null,
      lastRestoreDrillFailedAt: null,
      lastWalFailedAt: null,
      lastBaseAt: null,
      lastBaseFailedAt: null,
      archiveOff: null,
      storageBytes: null,
      storageBudgetBytes: 0,
      keyExpiresAt: null,
    });
  });

  it("[P0-15] the origin firewall is checked only when enabled: failed since the last success, or no success in 36 h", () => {
    const firewall = (
      f: Partial<HealthSnapshot["originFirewall"]>,
    ): Record<string, unknown> | undefined => {
      const s = healthy();
      s.originFirewall = {
        enabled: true,
        lastOkAt: ago(3600),
        lastFailedAt: null,
        certExpiresAt: null,
        ...f,
      };
      return evaluateHealth(s, NOW).find((a) => a.kind === "health.origin_firewall")?.detail;
    };
    const off = healthy();
    off.originFirewall = {
      enabled: false,
      lastOkAt: null,
      lastFailedAt: ago(60),
      certExpiresAt: ago(60),
    };
    expect(kinds(off)).toEqual([]);
    expect(firewall({})).toBeUndefined();
    expect(firewall({ lastOkAt: ago(35 * 3600) })).toBeUndefined();
    expect(firewall({ lastOkAt: ago(37 * 3600) })).toEqual({
      lastRefreshAgeHours: 37,
      failed: false,
      certExpiresInDays: null,
    });
    expect(firewall({ lastOkAt: null })).toEqual({
      lastRefreshAgeHours: null,
      failed: false,
      certExpiresInDays: null,
    });
    // A failure counts until a newer success.
    expect(firewall({ lastFailedAt: ago(60) })).toEqual({
      lastRefreshAgeHours: 1,
      failed: true,
      certExpiresInDays: null,
    });
    expect(firewall({ lastFailedAt: ago(7200) })).toBeUndefined();
    expect(THRESHOLDS.originFirewallMaxHours).toBe(36);
  });

  it("[P0-15] the origin certificate alerts from 30 days before it expires (and once expired), never while unknown", () => {
    const cert = (leftSec: number | null): Record<string, unknown> | undefined => {
      const s = healthy();
      s.originFirewall = {
        enabled: true,
        lastOkAt: ago(3600),
        lastFailedAt: null,
        certExpiresAt: leftSec === null ? null : ago(-leftSec),
      };
      return evaluateHealth(s, NOW).find((a) => a.kind === "health.origin_firewall")?.detail;
    };
    expect(cert(null)).toBeUndefined();
    expect(cert(30 * 86400)).toBeUndefined();
    expect(cert(400 * 86400)).toBeUndefined();
    expect(cert(30 * 86400 - 1)).toEqual({
      lastRefreshAgeHours: 1,
      failed: false,
      certExpiresInDays: 29,
    });
    expect(cert(-86400)).toMatchObject({ certExpiresInDays: -1 });
    expect(THRESHOLDS.originCertWarnDays).toBe(30);
  });

  it("[W6] health.demo_signin: only a failure newer than the last pass; never run, or a long time ago, is quiet", () => {
    const demo = (f: Partial<HealthSnapshot["demoSignIn"]>) => {
      const s = healthy();
      s.demoSignIn = { lastOkAt: null, lastFailedAt: null, ...f };
      return evaluateHealth(s, NOW).find((a) => a.kind === "health.demo_signin")?.detail;
    };
    expect(demo({})).toBeUndefined();
    expect(demo({ lastOkAt: ago(90 * 86_400) })).toBeUndefined();
    expect(demo({ lastOkAt: ago(60), lastFailedAt: ago(600) })).toBeUndefined();
    expect(demo({ lastOkAt: ago(7_200), lastFailedAt: ago(60) })).toEqual({ lastOkAgeHours: 2 });
    expect(demo({ lastFailedAt: ago(60) })).toEqual({ lastOkAgeHours: null });
  });

  it("[P5-12] health.synthetic: a failure newer than the last success, or no success for 30 min, only when enabled", () => {
    const synthetic = (
      f: Partial<HealthSnapshot["synthetic"]>,
    ): Record<string, unknown> | undefined => {
      const s = healthy();
      s.synthetic = { enabled: true, lastOkAt: ago(600), lastFailedAt: null, ...f };
      return evaluateHealth(s, NOW).find((a) => a.kind === "health.synthetic")?.detail;
    };
    const off = healthy();
    off.synthetic = { enabled: false, lastOkAt: null, lastFailedAt: ago(60) };
    expect(kinds(off)).toEqual([]);
    expect(synthetic({})).toBeUndefined();
    // Exactly 30 minutes is still inside; a second more is not.
    expect(synthetic({ lastOkAt: ago(30 * 60) })).toBeUndefined();
    expect(synthetic({ lastOkAt: ago(30 * 60 + 1) })).toEqual({ lastOkAgeMin: 30, failed: false });
    // Never succeeded (or the container never starts): alerts at once, as health.origin_firewall does.
    expect(synthetic({ lastOkAt: null })).toEqual({ lastOkAgeMin: null, failed: false });
    // A failure counts until a newer success.
    expect(synthetic({ lastFailedAt: ago(60) })).toEqual({ lastOkAgeMin: 10, failed: true });
    expect(synthetic({ lastFailedAt: ago(900) })).toBeUndefined();
    expect(THRESHOLDS.syntheticMaxMin).toBe(30);
  });

  it("[P0-15] a snapshot stored before the C1b origin-firewall field existed still parses (off)", () => {
    const old = JSON.parse(JSON.stringify(healthy())) as Record<string, unknown>;
    delete old.originFirewall;
    expect(healthSnapshotSchema.parse(old).originFirewall).toEqual({
      enabled: false,
      lastOkAt: null,
      lastFailedAt: null,
      certExpiresAt: null,
    });
  });

  it("[P0-15] a snapshot stored before 0019 (no certExpiresAt) still parses, expiry unknown", () => {
    const old = JSON.parse(JSON.stringify(healthy())) as {
      originFirewall: Record<string, unknown>;
    };
    old.originFirewall = { enabled: true, lastOkAt: null, lastFailedAt: null };
    expect(healthSnapshotSchema.parse(old).originFirewall.certExpiresAt).toBeNull();
  });

  it("unknown values (a check that could not run) never raise a false alarm by themselves", () => {
    const s = healthy();
    s.disk = { path: "/", usedPct: null };
    s.queues = [];
    s.outbox = { pending: null, oldestAgeSec: null };
    expect(kinds(s)).toEqual([]);
  });
});

describe("[P1-10] notifications partitions ahead", () => {
  it("alerts below 2 months ahead, not at 2 or when unknown", () => {
    const at = (n: number | null): string[] =>
      evaluateHealth(
        { ...healthy(), partitions: { notificationsMonthsAhead: n, auditMonthsAhead: 3 } },
        NOW,
      ).map((a) => a.kind);
    expect(at(1)).toContain("health.partitions");
    expect(at(0)).toContain("health.partitions");
    expect(at(THRESHOLDS.partitionMonthsAhead)).not.toContain("health.partitions");
    expect(at(null)).not.toContain("health.partitions");
  });

  it("reads a snapshot stored before P1-10 (no partitions field)", () => {
    const { partitions: _drop, ...old } = healthy();
    expect(healthSnapshotSchema.parse(old).partitions).toEqual({
      notificationsMonthsAhead: null,
      auditMonthsAhead: null,
    });
  });
});

describe("[P2-13] audit_logs partitions ahead (step F2)", () => {
  const alerts = (notifications: number | null, audit: number | null) =>
    evaluateHealth(
      {
        ...healthy(),
        partitions: { notificationsMonthsAhead: notifications, auditMonthsAhead: audit },
      },
      NOW,
    ).filter((a) => a.kind === "health.partitions");

  it("alerts below 2 audit months ahead, not at 2 or when unknown", () => {
    expect(alerts(3, 1)).toHaveLength(1);
    expect(alerts(3, 0)[0]?.detail).toEqual({ monthsAhead: { audit_logs: 0 } });
    expect(alerts(3, THRESHOLDS.partitionMonthsAhead)).toEqual([]);
    expect(alerts(3, null)).toEqual([]);
  });

  it("raises one alert naming both tables when both are short", () => {
    const both = alerts(1, 0);
    expect(both).toHaveLength(1);
    expect(both[0]?.detail).toEqual({ monthsAhead: { notifications: 1, audit_logs: 0 } });
  });

  it("reads a snapshot stored before P2-13 (no auditMonthsAhead)", () => {
    const old = { ...healthy(), partitions: { notificationsMonthsAhead: 3 } };
    expect(healthSnapshotSchema.parse(old).partitions).toEqual({
      notificationsMonthsAhead: 3,
      auditMonthsAhead: null,
    });
  });
});

describe("[P1-13] sweep runtime alarms (ARCHITECTURE §4: late or slow scheduled sweeps)", () => {
  const withSweep = (
    sweep: { name: string; lastRunAt: string | null; lastRunMs: number | null },
    uptimeSec = 3600,
  ): HealthSnapshot => {
    const s = healthy();
    s.scheduler = { ...s.scheduler, uptimeSec };
    s.sweeps = s.sweeps.map((w) => (w.name === sweep.name ? sweep : w));
    return s;
  };
  const sweepAlert = (s: HealthSnapshot) =>
    evaluateHealth(s, NOW).find((a) => a.kind === "health.sweep")?.detail;

  it("a daily sweep 26 h old is fine; past 26 h (interval + 2 h grace) it is late", () => {
    const day = 86_400;
    expect(
      sweepAlert(withSweep({ name: "points-expiry", lastRunAt: ago(day + 7200), lastRunMs: 900 })),
    ).toBeUndefined();
    expect(
      sweepAlert(withSweep({ name: "points-expiry", lastRunAt: ago(day + 7201), lastRunMs: 900 })),
    ).toEqual({ late: [{ name: "points-expiry", lastRunAgeSec: day + 7201 }], slow: [] });
  });

  it("a run over its limit is slow even though it finished (15 min for points expiry)", () => {
    expect(
      sweepAlert(withSweep({ name: "points-expiry", lastRunAt: ago(60), lastRunMs: 900_000 })),
    ).toBeUndefined();
    expect(
      sweepAlert(withSweep({ name: "points-expiry", lastRunAt: ago(60), lastRunMs: 900_001 })),
    ).toEqual({ late: [], slow: [{ name: "points-expiry", lastRunMs: 900_001 }] });
  });

  it("never run: no alarm while a fresh worker could not have run it yet, then late", () => {
    const never = { name: "requests-expire", lastRunAt: null, lastRunMs: null };
    expect(sweepAlert(withSweep(never, 900))).toBeUndefined();
    expect(sweepAlert(withSweep(never, 901))).toEqual({
      late: [{ name: "requests-expire", lastRunAgeSec: null }],
      slow: [],
    });
  });

  it("no false alarm while the database can't be read, and unknown names are ignored", () => {
    const s = withSweep({ name: "points-expiry", lastRunAt: null, lastRunMs: null }, 999_999);
    s.db = { ok: false, ms: 1500, sizeBytes: null };
    expect(sweepAlert(s)).toBeUndefined();
    const t = healthy();
    t.sweeps.push({ name: "retired-sweep", lastRunAt: null, lastRunMs: 10_000_000 });
    expect(sweepAlert(t)).toBeUndefined();
  });

  it("reads a snapshot stored before P1-13 (no sweeps field)", () => {
    const { sweeps: _drop, ...old } = healthy();
    expect(healthSnapshotSchema.parse(old).sweeps).toEqual([]);
  });
});

describe("[P2-16] redis-queue used_memory alert at 70% of maxmemory (FOLLOWUPS 40)", () => {
  const MB = 1024 * 1024;
  const at = (used: number | null, max: number | null, ok = true) =>
    evaluateHealth(
      { ...healthy(), redis: { ok, ms: 1, usedMemoryBytes: used, maxMemoryBytes: max } },
      NOW,
    ).filter((a) => a.kind === "health.redis_memory");

  it("below 70% raises nothing; at and above 70% raises health.redis_memory with the numbers", () => {
    expect(THRESHOLDS.redisMemoryPct).toBe(70);
    expect(at(134 * MB, 192 * MB)).toEqual([]); // 69.8%
    expect(at(0, 192 * MB)).toEqual([]);
    const seventy = at(70 * MB, 100 * MB);
    expect(seventy).toHaveLength(1);
    expect(seventy[0]).toEqual({
      kind: "health.redis_memory",
      category: "ops",
      detail: { usedPct: 70, usedMemoryBytes: 70 * MB, maxMemoryBytes: 100 * MB },
    });
    expect(at(190 * MB, 192 * MB)).toHaveLength(1);
    expect(at(250 * MB, 192 * MB)).toHaveLength(1); // over maxmemory (it refuses writes): still alerts
  });

  it("maxmemory 0 (no limit set) or an unread value never alerts", () => {
    expect(at(900 * MB, 0)).toEqual([]);
    expect(at(900 * MB, null)).toEqual([]);
    expect(at(null, 192 * MB)).toEqual([]);
    expect(at(null, null, false).length).toBe(0); // health.redis covers a Redis that doesn't answer
  });

  it("parseRedisMemory reads used_memory and maxmemory from INFO memory, not their look-alikes", () => {
    const info = [
      "# Memory",
      "used_memory:1048576",
      "used_memory_human:1.00M",
      "used_memory_rss:9437184",
      "used_memory_peak:2097152",
      "maxmemory:201326592",
      "maxmemory_human:192.00M",
      "maxmemory_policy:noeviction",
      "",
    ].join("\r\n");
    expect(parseRedisMemory(info)).toEqual({ usedMemoryBytes: 1048576, maxMemoryBytes: 201326592 });
    expect(parseRedisMemory("# Memory\r\nused_memory:5\r\nmaxmemory:0\r\n")).toEqual({
      usedMemoryBytes: 5,
      maxMemoryBytes: 0,
    });
    expect(parseRedisMemory("")).toEqual({ usedMemoryBytes: null, maxMemoryBytes: null });
    expect(parseRedisMemory("used_memory:abc\r\nmaxmemory:-1\r\n")).toEqual({
      usedMemoryBytes: null,
      maxMemoryBytes: null,
    });
  });

  it("reads a snapshot stored before P2-16 (no memory fields)", () => {
    const old = { ...healthy(), redis: { ok: true, ms: 1 } };
    expect(healthSnapshotSchema.parse(old).redis).toEqual({
      ok: true,
      ms: 1,
      usedMemoryBytes: null,
      maxMemoryBytes: null,
    });
  });
});
