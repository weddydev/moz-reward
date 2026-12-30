import { describe, expect, it } from "vitest";
import { healthSnapshotSchema } from "@/server/ops/health-rules";
import { failedJobView, integrityView, workerView } from "./ops-view";

const NOW = new Date("2026-12-07T14:15:00Z");
const ago = (sec: number): string => new Date(NOW.getTime() - sec * 1000).toISOString();

/** A minimal valid snapshot (the schema fills the rest), taken and heartbeat at the given ages. */
const snap = (takenSec: number, schedulerSec: number | null) =>
  healthSnapshotSchema.parse({
    takenAt: ago(takenSec),
    db: { ok: true, ms: 1, sizeBytes: 1 },
    redis: { ok: true, ms: 1, usedMemoryBytes: null, maxMemoryBytes: null },
    cache: { ok: true, ms: 1 },
    scheduler: { lastRunAt: schedulerSec === null ? null : ago(schedulerSec), uptimeSec: 60 },
    queues: [],
    outbox: { pending: 0, oldestAgeSec: 0 },
    failedJobs: { unresolved: 0, recent: 0 },
    disk: { path: "/", usedPct: 1 },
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
      storageBudgetBytes: 1,
      keyExpiresAt: null,
    },
    originFirewall: { enabled: false, lastOkAt: null, lastFailedAt: null, certExpiresAt: null },
    synthetic: { enabled: false, lastOkAt: null, lastFailedAt: null },
    demoSignIn: { lastOkAt: null, lastFailedAt: null },
    email: { sentToday: 0, cap: 400 },
    sentry: { sentThisMonth: null, quota: 5000 },
    sse: { connections: null },
  });

describe("[P2-15] System page: worker row (plan §4, 180 s)", () => {
  it("179 s since the worker was last seen is running; 181 s is red with the last-seen time", () => {
    expect(workerView(snap(179, 400), NOW)).toEqual({
      stale: false,
      text: "Worker running · last seen 2 min ago",
    });
    const stale = workerView(snap(181, 900), NOW);
    expect(stale.stale).toBe(true);
    expect(stale.text).toMatch(/^Worker last seen 7 Dec 2026, 14:11 \(3 min ago\)$/);
  });

  it("the newer of the snapshot and the scheduler heartbeat counts; 12 min reads as minutes", () => {
    expect(workerView(snap(900, 30), NOW).stale).toBe(false);
    expect(workerView(snap(720, null), NOW).text).toMatch(/\(12 min ago\)$/);
  });

  it("no snapshot at all is red", () => {
    expect(workerView(null, NOW)).toEqual({
      stale: true,
      text: "Worker has not reported yet: check that it is running.",
    });
  });
});

describe("[P2-15] System page: failed job rows", () => {
  const row = {
    id: "00000000-0000-4000-8000-000000000001",
    queue: "email",
    jobName: "magic-link",
    attempts: 3,
    retryCount: 0,
    failedAt: NOW,
    error: "Error: smtp refused",
    erased: false,
    resolutionNote: null,
  };

  it("only a failed row offers Retry and Discard; an erased one offers Discard only", () => {
    expect(failedJobView({ ...row, status: "failed" })).toMatchObject({
      job: "email:magic-link",
      statusLabel: "Failed",
      tone: "danger",
      canRetry: true,
      canDiscard: true,
      canDiscardLike: false,
      note: null,
    });
    // fix-qa-1212 M7: only a failed file job offers "Discard all like this".
    expect(
      failedJobView({ ...row, queue: "pdf", jobName: "kit", status: "failed" }).canDiscardLike,
    ).toBe(true);
    expect(
      failedJobView({ ...row, queue: "pdf", jobName: "kit", status: "retrying" }).canDiscardLike,
    ).toBe(false);
    expect(failedJobView({ ...row, status: "failed", erased: true })).toMatchObject({
      canRetry: false,
      canDiscard: true,
      note: "Data erased: discard only",
    });
    for (const status of ["retrying", "succeeded", "discarded"] as const) {
      expect(failedJobView({ ...row, status }), status).toMatchObject({
        canRetry: false,
        canDiscard: false,
      });
    }
    expect(
      failedJobView({
        ...row,
        status: "failed",
        retryCount: 1,
        resolutionNote: "Job data expired; discard it",
      }),
    ).toMatchObject({ retries: 1, note: "Job data expired; discard it", statusLabel: "Failed" });
  });
});

describe("[P2-15] System page: integrity card", () => {
  it("counts per check (only those with issues), the oldest list, and the last run", () => {
    const v = integrityView(
      {
        counts: { membership_counters: 2, receipt_numbers: 1 },
        oldest: [{ check: "receipt_numbers", entity: "shop", entityId: "s-1", detectedAt: NOW }],
      },
      ago(3600),
      NOW,
    );
    expect(v.total).toBe(3);
    expect(v.counts.map((c) => [c.label, c.n])).toEqual([
      ["Membership counters", 2],
      ["Receipt numbers", 1],
    ]);
    expect(v.oldest[0]).toMatchObject({ label: "Receipt numbers", entity: "shop s-1" });
    expect(v.lastRun).toMatch(/^7 Dec 2026, 13:15 \(1 h ago\)$/);
    expect(integrityView({ counts: {}, oldest: [] }, null, NOW)).toMatchObject({
      total: 0,
      counts: [],
      lastRun: "No run recorded yet",
    });
  });
});
