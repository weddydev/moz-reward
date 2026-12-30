import { formatDate, formatDateTime } from "@/lib/format-date";
import {
  evaluateHealth,
  failedSinceSuccess,
  type HealthSnapshot,
  redisMemoryPct,
  sameUtcMonth,
  secondsUntil,
  THRESHOLDS,
} from "@/server/ops/health-rules";

/**
 * What the admin System page shows (P0-13, ARCHITECTURE §11), derived from the health monitor's latest snapshot.
 * Pure, so the wording and thresholds are unit-tested; the page only lays it out. Uses the monitor's own
 * thresholds (health-rules.ts), so the page and the alert emails always agree.
 */
export function ageText(sec: number | null): string {
  if (sec === null) return "never";
  if (sec < 120) return `${String(sec)} s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${String(min)} min`;
  const hours = Math.floor(min / 60);
  if (hours < 48)
    return min % 60 === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(min % 60)} min`;
  return `${String(Math.floor(hours / 24))} days`;
}

/** An age said as a time ago: under 5 s is "just now" (never "0 s ago"); no time at all is "never". */
export function agoText(sec: number | null): string {
  if (sec === null) return "never";
  if (sec < 5) return "just now";
  return `${ageText(sec)} ago`;
}

/** Plain names for the alerts the monitor raises (System page); an unknown kind shows as it is. */
const ALERT_LABELS: Readonly<Record<string, string>> = {
  "health.db": "Database not answering",
  "health.redis": "Redis not answering",
  "health.redis_memory": "Redis (queue) memory filling up",
  "health.scheduler": "Scheduler late",
  "health.queue_lag": "Queue lag",
  "outbox.stale": "Outbox behind",
  "health.partitions": "Partitions running out",
  "health.sweep": "Sweep late or slow",
  "health.failed_jobs": "Failed jobs",
  "health.disk": "Disk filling up",
  "health.backup": "Backups late",
  "health.origin_firewall": "Origin firewall refresh",
  "health.synthetic": "Synthetic check failed",
  "health.demo_signin": "Demo sign-in check failed",
  "quota.email": "Email quota",
  "quota.email_month": "Email quota (month)",
  "quota.sentry": "Sentry quota",
  "quota.r2_storage": "R2 storage quota",
  "quota.r2_ops": "R2 operations quota",
  "quota.uptime_monitors": "UptimeRobot monitors quota",
};
export const alertLabel = (kind: string): string => ALERT_LABELS[kind] ?? kind;

export function bytesText(bytes: number | null): string {
  if (bytes === null) return "unknown";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${String(Math.round(bytes / 1024 ** 2))} MB`;
}

const NUM = new Intl.NumberFormat("en-GB");

export function quotaView(
  used: number | null,
  cap: number,
): { text: string; pct: number | null; warn: boolean } {
  if (used === null) return { text: "Not counted yet", pct: null, warn: false };
  const pct = Math.round((used / cap) * 100);
  return {
    text: `${NUM.format(used)} of ${NUM.format(cap)} (${String(pct)}%)`,
    pct,
    warn: pct >= THRESHOLDS.quotaPct,
  };
}

/**
 * A provider reading (P5-12 step C2): used of the free allowance, when it was read, and the alert's own rule for the
 * warning (unrounded: 69.6% is not yet a warning). Not read = "Not checked yet" (no token, or the hourly check
 * hasn't run); `bytes` shows sizes (decimal GB) instead of counts.
 */
export function providerQuotaView(
  used: number | null,
  cap: number,
  checkedAt: string | null,
  now: Date,
  opts: { bytes?: boolean } = {},
): { text: string; warn: boolean } {
  if (used === null || checkedAt === null || cap <= 0)
    return { text: "Not checked yet", warn: false };
  const share = (used / cap) * 100;
  // Decimal GB, as Cloudflare states the free 10 GB.
  const fmt = (v: number): string =>
    opts.bytes ? `${(v / 1_000_000_000).toFixed(1)} GB` : NUM.format(v);
  return {
    text: `${fmt(used)} of ${fmt(cap)} (${String(Math.floor(share))}%) · checked ${agoText(ageOf(checkedAt, now))}`,
    warn: share >= THRESHOLDS.quotaPct,
  };
}

const ageOf = (iso: string | null, now: Date): number | null =>
  iso === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 1000));

export type SystemView = {
  takenAt: string;
  takenAgo: string;
  stale: boolean;
  status: Array<{ label: string; ok: boolean; detail: string }>;
  queues: Array<HealthSnapshot["queues"][number] & { lag: string; lagging: boolean }>;
  outbox: { pending: number | null; oldest: string; late: boolean };
  failedJobs: HealthSnapshot["failedJobs"];
  backups: { enabled: boolean; rows: Array<{ label: string; value: string }> };
  disk: { path: string; text: string; warn: boolean };
  dbSize: string;
  email: ReturnType<typeof quotaView>;
  emailMonth: ReturnType<typeof quotaView>;
  sentry: ReturnType<typeof quotaView>;
  /** P5-12 step C2: R2 (whole account) and UptimeRobot, read hourly from their usage APIs. */
  providers: {
    r2Storage: ReturnType<typeof providerQuotaView>;
    r2ClassA: ReturnType<typeof providerQuotaView>;
    r2ClassB: ReturnType<typeof providerQuotaView>;
    uptimeMonitors: ReturnType<typeof providerQuotaView>;
  };
  sse: string;
  alerts: string[];
};

function providerViews(p: HealthSnapshot["providers"], now: Date): SystemView["providers"] {
  // Operations restart on the 1st (UTC): a reading from last month is not this month's count.
  const opsAt = sameUtcMonth(p.r2.checkedAt, now) ? p.r2.checkedAt : null;
  return {
    r2Storage: providerQuotaView(p.r2.storageBytes, p.r2.storageCap, p.r2.checkedAt, now, {
      bytes: true,
    }),
    r2ClassA: providerQuotaView(p.r2.classA, p.r2.classACap, opsAt, now),
    r2ClassB: providerQuotaView(p.r2.classB, p.r2.classBCap, opsAt, now),
    uptimeMonitors: providerQuotaView(p.uptime.monitors, p.uptime.cap, p.uptime.checkedAt, now),
  };
}

/** The staging origin lock's daily refresh (P0-15 C1b); same rule as health.origin_firewall. */
function originFirewallStatus(
  f: HealthSnapshot["originFirewall"],
  now: Date,
): SystemView["status"][number] {
  const okAge = ageOf(f.lastOkAt, now);
  const failed = failedSinceSuccess(f.lastFailedAt, f.lastOkAt);
  const late = okAge === null || okAge > THRESHOLDS.originFirewallMaxHours * 3600;
  return {
    label: "Origin firewall",
    ok: !failed && !late,
    detail: failed
      ? `last refresh failed ${agoText(ageOf(f.lastFailedAt, now))}`
      : `last refresh ${agoText(okAge)}`,
  };
}

/** The synthetic checks every 10 min (P5-12 step D); same rule as health.synthetic. */
function syntheticStatus(f: HealthSnapshot["synthetic"], now: Date): SystemView["status"][number] {
  const okAge = ageOf(f.lastOkAt, now);
  const failed = failedSinceSuccess(f.lastFailedAt, f.lastOkAt);
  const late = okAge === null || okAge > THRESHOLDS.syntheticMaxMin * 60;
  return {
    label: "Synthetic checks",
    ok: !failed && !late,
    detail: failed
      ? `last run failed ${agoText(ageOf(f.lastFailedAt, now))}`
      : `last pass ${agoText(okAge)}`,
  };
}

/** The demo sign-in check, at staging releases and demo resets; same rule as health.demo_signin (never "late"). */
function demoSignInStatus(
  f: HealthSnapshot["demoSignIn"],
  now: Date,
): SystemView["status"][number] {
  const failed = failedSinceSuccess(f.lastFailedAt, f.lastOkAt);
  return {
    label: "Demo sign-in check",
    ok: !failed,
    detail: failed
      ? `last run failed ${agoText(ageOf(f.lastFailedAt, now))}`
      : `last pass ${agoText(ageOf(f.lastOkAt, now))}`,
  };
}

/** The staging origin certificate (P0-15 C1b, recorded at each release); same rule as health.origin_firewall. */
function originCertStatus(
  f: HealthSnapshot["originFirewall"],
  now: Date,
): SystemView["status"][number] {
  if (f.certExpiresAt === null) {
    return { label: "Origin certificate", ok: true, detail: "expiry not recorded yet" };
  }
  const left = secondsUntil(f.certExpiresAt, now) ?? 0;
  return {
    label: "Origin certificate",
    ok: left >= THRESHOLDS.originCertWarnDays * 86400,
    detail: `expires ${formatDate(new Date(f.certExpiresAt))}`,
  };
}

/** redis-queue: answering, and (P2-16 K) its memory under the health.redis_memory threshold. */
function redisQueueStatus(r: HealthSnapshot["redis"]): SystemView["status"][number] {
  if (!r.ok) return { label: "Redis (queue)", ok: false, detail: "not answering" };
  const memPct = redisMemoryPct(r);
  return {
    label: "Redis (queue)",
    ok: memPct === null || memPct < THRESHOLDS.redisMemoryPct,
    detail:
      memPct === null
        ? `${String(r.ms)} ms`
        : `${String(r.ms)} ms · memory ${String(Math.floor(memPct))}% of ${bytesText(r.maxMemoryBytes)}`,
  };
}

export function systemView(s: HealthSnapshot, now: Date): SystemView {
  const takenAge = ageOf(s.takenAt, now) ?? 0;
  const schedulerAge = ageOf(s.scheduler.lastRunAt, now);
  return {
    takenAt: formatDateTime(new Date(s.takenAt)),
    takenAgo: agoText(takenAge),
    stale: takenAge * 1000 > 3 * 60_000,
    status: [
      {
        label: "Database",
        ok: s.db.ok,
        detail: s.db.ok ? `${String(s.db.ms)} ms` : "not answering",
      },
      redisQueueStatus(s.redis),
      {
        label: "Redis (cache)",
        ok: s.cache.ok,
        detail: s.cache.ok
          ? `${String(s.cache.ms)} ms`
          : "not answering (the app runs without it, slower)",
      },
      {
        label: "Scheduler",
        ok: schedulerAge !== null && schedulerAge <= THRESHOLDS.schedulerStaleSec,
        detail: `last heartbeat ${agoText(schedulerAge)}`,
      },
      ...(s.originFirewall.enabled
        ? [originFirewallStatus(s.originFirewall, now), originCertStatus(s.originFirewall, now)]
        : []),
      ...(s.synthetic.enabled ? [syntheticStatus(s.synthetic, now)] : []),
      ...(s.demoSignIn.lastOkAt !== null || s.demoSignIn.lastFailedAt !== null
        ? [demoSignInStatus(s.demoSignIn, now)]
        : []),
    ],
    queues: s.queues.map((q) => ({
      ...q,
      lag: ageText(q.lagSec),
      lagging: q.lagSec > THRESHOLDS.queueLagSec,
    })),
    outbox: {
      pending: s.outbox.pending,
      oldest: s.outbox.oldestAgeSec === null ? "unknown" : ageText(s.outbox.oldestAgeSec),
      late: (s.outbox.oldestAgeSec ?? 0) > THRESHOLDS.outboxAgeSec,
    },
    failedJobs: s.failedJobs,
    backups: s.backups.enabled
      ? {
          enabled: true,
          rows: [
            { label: "Last nightly dump", value: agoText(ageOf(s.backups.lastDumpAt, now)) },
            { label: "Last WAL archive", value: agoText(ageOf(s.backups.lastWalAt, now)) },
            { label: "Last base backup", value: agoText(ageOf(s.backups.lastBaseAt, now)) },
            ...(s.backups.archiveOff === true
              ? [{ label: "WAL archiving", value: "off (archive-off lever)" }]
              : []),
            {
              label: "Backup storage",
              value:
                s.backups.storageBytes === null
                  ? "unknown"
                  : `${(s.backups.storageBytes / 1e9).toFixed(2)} of ${(s.backups.storageBudgetBytes / 1e9).toFixed(0)} GB`,
            },
            {
              label: "Last restore drill",
              value: agoText(ageOf(s.backups.lastRestoreDrillAt, now)),
            },
          ],
        }
      : { enabled: false, rows: [] },
    disk: {
      path: s.disk.path,
      text: s.disk.usedPct === null ? "unknown" : `${String(Math.round(s.disk.usedPct))}% used`,
      warn: (s.disk.usedPct ?? 0) >= THRESHOLDS.diskPct,
    },
    dbSize: bytesText(s.db.sizeBytes),
    email: quotaView(s.email.sentToday, s.email.cap),
    emailMonth: quotaView(s.emailMonth.sent, s.emailMonth.cap),
    sentry: quotaView(s.sentry.sentThisMonth, s.sentry.quota),
    providers: providerViews(s.providers, now),
    sse:
      s.sse.connections === null
        ? "Not counted yet (comes with live updates)"
        : String(s.sse.connections),
    alerts: evaluateHealth(s, new Date(s.takenAt)).map((a) => alertLabel(a.kind)),
  };
}
