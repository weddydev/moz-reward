import { describe, expect, it } from "vitest";
import type { HealthSnapshot } from "@/server/ops/health-rules";
import { healthSnapshotSchema } from "@/server/ops/health-rules";
import { agoText, ageText, bytesText, quotaView, systemView } from "./view-model";

const NOW = new Date("2026-11-10T12:00:00Z");
const ago = (sec: number): string => new Date(NOW.getTime() - sec * 1000).toISOString();

const snapshot = (over: Partial<HealthSnapshot> = {}): HealthSnapshot => ({
  takenAt: ago(35),
  db: { ok: true, ms: 3, sizeBytes: 52_428_800 },
  redis: { ok: true, ms: 1, usedMemoryBytes: null, maxMemoryBytes: null },
  cache: { ok: false, ms: 250 },
  scheduler: { lastRunAt: ago(20), uptimeSec: 3600 },
  queues: [{ name: "email", waiting: 2, active: 1, delayed: 0, failed: 0, lagSec: 75 }],
  outbox: { pending: 0, oldestAgeSec: 0 },
  failedJobs: { unresolved: 1, recent: 0 },
  disk: { path: "/", usedPct: 41.4 },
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
  email: { sentToday: 290, cap: 400 },
  emailMonth: { sent: 240, cap: 3000 },
  sentry: { sentThisMonth: null, quota: 5000 },
  providers: {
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
  },
  sse: { connections: null },
  partitions: { notificationsMonthsAhead: null, auditMonthsAhead: null },
  sweeps: [],
  ...over,
});

describe("[P0-13] System page view model", () => {
  it("ages and sizes read plainly", () => {
    expect(ageText(35)).toBe("35 s");
    expect(ageText(240)).toBe("4 min");
    expect(ageText(3 * 3600 + 300)).toBe("3 h 5 min");
    expect(ageText(2 * 86400 + 10)).toBe("2 days");
    expect(ageText(null)).toBe("never");
    expect(agoText(0)).toBe("just now");
    expect(agoText(4)).toBe("just now");
    expect(agoText(35)).toBe("35 s ago");
    expect(agoText(null)).toBe("never");
    expect(bytesText(52_428_800)).toBe("50 MB");
    expect(bytesText(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(bytesText(null)).toBe("unknown");
  });

  it("quotas: used of cap with a percentage; 70% or more is a warning; unknown is said so", () => {
    expect(quotaView(290, 400)).toEqual({ text: "290 of 400 (73%)", pct: 73, warn: true });
    // P5-12: the month counter uses the same view (Resend's 3,000 a month).
    expect(
      systemView(snapshot({ emailMonth: { sent: 2_200, cap: 3000 } }), NOW).emailMonth,
    ).toMatchObject({
      text: "2,200 of 3,000 (73%)",
      warn: true,
    });
    expect(quotaView(10, 400)).toEqual({ text: "10 of 400 (3%)", pct: 3, warn: false });
    expect(quotaView(3500, 5000)).toEqual({ text: "3,500 of 5,000 (70%)", pct: 70, warn: true });
    expect(quotaView(null, 5000)).toEqual({ text: "Not counted yet", pct: null, warn: false });
  });

  it("[P5-12] provider readings: used of the free tier, when checked, warning on the alert's rule; unread says so", () => {
    expect(systemView(snapshot(), NOW).providers).toEqual({
      r2Storage: { text: "Not checked yet", warn: false },
      r2ClassA: { text: "Not checked yet", warn: false },
      r2ClassB: { text: "Not checked yet", warn: false },
      uptimeMonitors: { text: "Not checked yet", warn: false },
    });
    const checkedAt = new Date(NOW.getTime() - 20 * 60_000).toISOString();
    const v = systemView(
      snapshot({
        providers: {
          r2: {
            checkedAt,
            storageBytes: 7_000_000_000,
            storageCap: 10_000_000_000,
            classA: 699_999,
            classACap: 1_000_000,
            classB: 120_000,
            classBCap: 10_000_000,
          },
          uptime: { checkedAt, monitors: 35, cap: 50 },
        },
      }),
      NOW,
    ).providers;
    expect(v.r2Storage).toEqual({
      text: "7.0 GB of 10.0 GB (70%) · checked 20 min ago",
      warn: true,
    });
    // 69.9999% is not yet the alert, though it would round to 70.
    expect(v.r2ClassA).toEqual({
      text: "699,999 of 1,000,000 (69%) · checked 20 min ago",
      warn: false,
    });
    expect(v.r2ClassB.warn).toBe(false);
    expect(v.uptimeMonitors).toEqual({ text: "35 of 50 (70%) · checked 20 min ago", warn: true });
  });

  it("[P5-12] last month's operations reading shows as not checked this month; storage still shows", () => {
    const v = systemView(
      snapshot({
        providers: {
          r2: {
            checkedAt: "2000-01-31T23:17:00Z",
            storageBytes: 1_000_000_000,
            storageCap: 10_000_000_000,
            classA: 900_000,
            classACap: 1_000_000,
            classB: 1,
            classBCap: 10_000_000,
          },
          uptime: { checkedAt: null, monitors: null, cap: 50 },
        },
      }),
      NOW,
    ).providers;
    expect(v.r2ClassA).toEqual({ text: "Not checked yet", warn: false });
    expect(v.r2Storage.text).toMatch(/^1\.0 GB of 10\.0 GB \(10%\) · checked /);
  });

  it("status rows, lagging queues and a fresh snapshot", () => {
    const v = systemView(snapshot(), NOW);
    expect(v.stale).toBe(false);
    expect(v.takenAgo).toBe("35 s ago");
    expect(v.status.map((s) => [s.label, s.ok])).toEqual([
      ["Database", true],
      ["Redis (queue)", true],
      ["Redis (cache)", false],
      ["Scheduler", true],
    ]);
    expect(v.queues[0]).toMatchObject({ name: "email", lag: "75 s", lagging: true });
    expect(v.backups).toEqual({ enabled: false, rows: [] });
    expect(v.alerts).toEqual(["Queue lag", "Email quota"]);
  });

  it("[P0-15] enabled backups list dump, WAL, base, storage and drill; the archive-off lever shows only while on", () => {
    const backups = {
      ...snapshot().backups,
      enabled: true,
      lastDumpAt: ago(3600),
      lastWalAt: ago(40),
      lastBaseAt: ago(2 * 86400),
      lastRestoreDrillAt: ago(86400),
      storageBytes: 1_234_000_000,
    };
    const rows = (archiveOff: boolean | null): string[] =>
      systemView(snapshot({ backups: { ...backups, archiveOff } }), NOW).backups.rows.map(
        (r) => `${r.label}: ${r.value}`,
      );
    expect(rows(false)).toEqual([
      "Last nightly dump: 1 h ago",
      "Last WAL archive: 40 s ago",
      "Last base backup: 2 days ago",
      "Backup storage: 1.23 of 2 GB",
      "Last restore drill: 24 h ago",
    ]);
    expect(rows(true)).toContain("WAL archiving: off (archive-off lever)");
  });

  it("[P0-15] the origin firewall shows as a status row only where it runs, with the alert's rule", () => {
    const row = (f: Partial<HealthSnapshot["originFirewall"]>) =>
      systemView(
        snapshot({
          originFirewall: {
            enabled: true,
            lastOkAt: ago(3 * 3600),
            lastFailedAt: null,
            certExpiresAt: null,
            ...f,
          },
        }),
        NOW,
      ).status.find((s) => s.label === "Origin firewall");
    expect(systemView(snapshot(), NOW).status.map((s) => s.label)).not.toContain("Origin firewall");
    expect(row({})).toEqual({ label: "Origin firewall", ok: true, detail: "last refresh 3 h ago" });
    expect(row({ lastOkAt: ago(37 * 3600) })).toMatchObject({
      ok: false,
      detail: "last refresh 37 h ago",
    });
    expect(row({ lastOkAt: null })).toMatchObject({ ok: false, detail: "last refresh never" });
    expect(row({ lastFailedAt: ago(600) })).toEqual({
      label: "Origin firewall",
      ok: false,
      detail: "last refresh failed 10 min ago",
    });
  });

  it("[W6] the demo sign-in check shows as a status row only once it has run, with the alert's rule", () => {
    const row = (f: Partial<HealthSnapshot["demoSignIn"]>) =>
      systemView(
        snapshot({ demoSignIn: { lastOkAt: null, lastFailedAt: null, ...f } }),
        NOW,
      ).status.find((s) => s.label === "Demo sign-in check");
    expect(row({})).toBeUndefined();
    expect(row({ lastOkAt: ago(300) })).toEqual({
      label: "Demo sign-in check",
      ok: true,
      detail: "last pass 5 min ago",
    });
    expect(row({ lastOkAt: ago(900), lastFailedAt: ago(300) })).toEqual({
      label: "Demo sign-in check",
      ok: false,
      detail: "last run failed 5 min ago",
    });
  });

  it("[P5-12] the synthetic checks show as a status row only where they run, with the alert's rule", () => {
    const row = (f: Partial<HealthSnapshot["synthetic"]>) =>
      systemView(
        snapshot({ synthetic: { enabled: true, lastOkAt: ago(300), lastFailedAt: null, ...f } }),
        NOW,
      ).status.find((s) => s.label === "Synthetic checks");
    expect(systemView(snapshot(), NOW).status.map((s) => s.label)).not.toContain(
      "Synthetic checks",
    );
    expect(row({})).toEqual({ label: "Synthetic checks", ok: true, detail: "last pass 5 min ago" });
    expect(row({ lastOkAt: ago(31 * 60) })).toMatchObject({
      ok: false,
      detail: "last pass 31 min ago",
    });
    expect(row({ lastOkAt: null })).toMatchObject({ ok: false, detail: "last pass never" });
    expect(row({ lastFailedAt: ago(120) })).toEqual({
      label: "Synthetic checks",
      ok: false,
      detail: "last run failed 2 min ago",
    });
  });

  it("[P0-15] the origin certificate row sits next to the firewall row and turns red 30 days before expiry", () => {
    const cert = (certExpiresAt: string | null) =>
      systemView(
        snapshot({
          originFirewall: { enabled: true, lastOkAt: ago(3600), lastFailedAt: null, certExpiresAt },
        }),
        NOW,
      ).status.find((s) => s.label === "Origin certificate");
    expect(systemView(snapshot(), NOW).status.map((s) => s.label)).not.toContain(
      "Origin certificate",
    );
    expect(cert(null)).toEqual({
      label: "Origin certificate",
      ok: true,
      detail: "expiry not recorded yet",
    });
    expect(cert("2041-11-11T07:26:00Z")).toEqual({
      label: "Origin certificate",
      ok: true,
      detail: "expires 11 Nov 2041",
    });
    expect(cert(ago(-29 * 86400))).toMatchObject({ ok: false, detail: "expires 9 Dec 2026" });
  });

  it("stored snapshots are validated before rendering", () => {
    expect(healthSnapshotSchema.safeParse(snapshot()).success).toBe(true);
    expect(healthSnapshotSchema.safeParse({ takenAt: "x" }).success).toBe(false);
  });

  it("a snapshot older than 3 minutes is stale (the worker may be down)", () => {
    expect(systemView(snapshot({ takenAt: ago(200) }), NOW).stale).toBe(true);
  });
});

describe("[P2-16] System page: redis-queue memory in its status row (FOLLOWUPS 40)", () => {
  const MB = 1024 * 1024;
  const row = (used: number | null, max: number | null, ok = true) =>
    systemView(
      snapshot({ redis: { ok, ms: 2, usedMemoryBytes: used, maxMemoryBytes: max } }),
      NOW,
    ).status.find((s) => s.label === "Redis (queue)");

  it("shows memory as a share of maxmemory, amber from 70% with the health.redis_memory alert", () => {
    expect(row(48 * MB, 192 * MB)).toEqual({
      label: "Redis (queue)",
      ok: true,
      detail: "2 ms · memory 25% of 192 MB",
    });
    expect(row(140 * MB, 200 * MB)).toMatchObject({
      ok: false,
      detail: "2 ms · memory 70% of 200 MB",
    });
    const v = systemView(
      snapshot({ redis: { ok: true, ms: 2, usedMemoryBytes: 150 * MB, maxMemoryBytes: 192 * MB } }),
      NOW,
    );
    expect(v.alerts).toContain("Redis (queue) memory filling up");
  });

  it("no limit set (maxmemory 0) or not read: latency only, never amber; down: not answering", () => {
    expect(row(900 * MB, 0)).toEqual({ label: "Redis (queue)", ok: true, detail: "2 ms" });
    expect(row(null, null)).toEqual({ label: "Redis (queue)", ok: true, detail: "2 ms" });
    expect(row(null, null, false)).toEqual({
      label: "Redis (queue)",
      ok: false,
      detail: "not answering",
    });
  });
});
