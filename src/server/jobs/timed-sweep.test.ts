import { beforeEach, describe, expect, it, vi } from "vitest";
import { SweepIncomplete } from "@/server/ops/sweeps";
import { type SweepJob, timedSweep } from "./handlers";

const mocks = vi.hoisted(() => ({
  auditAs: vi.fn(),
  recordHeartbeat: vi.fn(),
  reportUnexpected: vi.fn(),
  logError: vi.fn(),
}));
vi.mock("@/server/observability/sentry", async (original) => ({
  ...(await original<object>()),
  reportUnexpected: mocks.reportUnexpected,
}));
vi.mock("@/server/log", async (original) => ({
  ...(await original<object>()),
  log: () => ({ error: mocks.logError, warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/server/services/audit", async (original) => ({
  ...(await original<object>()),
  auditAs: mocks.auditAs,
}));
vi.mock("@/server/repos/jobs", async (original) => ({
  ...(await original<object>()),
  recordHeartbeat: mocks.recordHeartbeat,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("[P5-14] timedSweep: a run that fails part-way", () => {
  const counts = { erased: 0, refused: 0, overdue: 0, files: 3 };

  it("[P5-14] audits what it changed, then fails, with no heartbeat", async () => {
    const failure = new SweepIncomplete("deletions-backstop: 1 request(s) failed", counts);
    await expect(timedSweep("deletions-backstop", () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(mocks.auditAs).toHaveBeenCalledTimes(1);
    expect(mocks.auditAs.mock.calls[0]?.[1]).toEqual({
      action: "system.sweep",
      entity: "data_requests",
      meta: { job: "deletions-backstop", ...counts, incomplete: true },
    });
    expect(mocks.recordHeartbeat).not.toHaveBeenCalled();
  });

  it("[P5-14] audits nothing when it changed nothing, or failed without saying what it did", async () => {
    for (const failure of [new SweepIncomplete("x", { ...counts, files: 0 }), new Error("x")])
      await expect(timedSweep("deletions-backstop", () => Promise.reject(failure))).rejects.toBe(
        failure,
      );
    expect(mocks.auditAs).not.toHaveBeenCalled();
  });

  it("[P5-14] a finished run is audited as before, with its heartbeat", async () => {
    expect(await timedSweep("deletions-backstop", () => Promise.resolve(counts))).toBe(counts);
    expect(mocks.auditAs.mock.calls[0]?.[1]).toMatchObject({
      meta: { job: "deletions-backstop", ...counts },
    });
    expect(mocks.recordHeartbeat).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] a finished run whose audit write fails still records its heartbeat, and the job fails", async () => {
    mocks.auditAs.mockRejectedValueOnce(new Error("audit down"));
    await expect(timedSweep("deletions-backstop", () => Promise.resolve(counts))).rejects.toThrow(
      "audit down",
    );
    expect(mocks.recordHeartbeat).toHaveBeenCalledTimes(1);
    // The retry finds nothing left to change, so what this run did is in the log and somebody is told.
    expect(mocks.logError.mock.calls[0]?.[0]).toMatchObject({
      sweep: "deletions-backstop",
      counts,
    });
    expect(mocks.reportUnexpected).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] a heartbeat that fails too doesn't hide the audit error", async () => {
    mocks.auditAs.mockRejectedValueOnce(new Error("audit down"));
    mocks.recordHeartbeat.mockRejectedValueOnce(new Error("heartbeat down"));
    await expect(timedSweep("deletions-backstop", () => Promise.resolve(counts))).rejects.toThrow(
      "audit down",
    );
  });

  it("[P5-14] a failed run whose audit write fails is reported, and fails with its own error", async () => {
    mocks.auditAs.mockRejectedValueOnce(new Error("audit down"));
    const failure = new SweepIncomplete("x", counts);
    await expect(timedSweep("deletions-backstop", () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(mocks.reportUnexpected).toHaveBeenCalledTimes(1);
  });

  /** A job as BullMQ hands it to each attempt: its progress outlives a failed one. */
  const fakeJob = () => {
    const job = {
      attemptsMade: 0,
      opts: { attempts: 3 },
      progress: 0 as unknown,
      updateProgress: vi.fn((p: unknown) => {
        job.progress = p;
        return Promise.resolve();
      }),
    };
    return job;
  };
  type FakeJob = ReturnType<typeof fakeJob>;
  const attempt = async (job: FakeJob, run: () => Promise<typeof counts>) => {
    try {
      return await timedSweep("deletions-backstop", run, job as unknown as SweepJob);
    } finally {
      job.attemptsMade += 1;
    }
  };
  const failing = (c: typeof counts) => () =>
    Promise.reject(new SweepIncomplete("x", { ...c, failed: 1 }));

  it("[P5-14] three failed attempts of one run write one incomplete row, with all they did", async () => {
    const job = fakeJob();
    await expect(attempt(job, failing({ ...counts, erased: 1, overdue: 2 }))).rejects.toThrow("x");
    await expect(attempt(job, failing({ ...counts, files: 0, overdue: 2 }))).rejects.toThrow("x");
    expect(mocks.auditAs).not.toHaveBeenCalled();
    await expect(attempt(job, failing({ ...counts, files: 2, overdue: 1 }))).rejects.toThrow("x");
    expect(mocks.auditAs).toHaveBeenCalledTimes(1);
    // What was done adds up; what was only seen (overdue, failed) is as the last attempt saw it.
    expect(mocks.auditAs.mock.calls[0]?.[1]).toMatchObject({
      meta: { erased: 1, files: 5, overdue: 1, failed: 1, incomplete: true },
    });
    // Retried by hand from the failed jobs: what is already on record isn't counted again.
    await attempt(job, () => Promise.resolve({ ...counts, files: 1 }));
    expect(mocks.auditAs.mock.calls[1]?.[1]).toMatchObject({ meta: { erased: 0, files: 1 } });
  });

  it("[P5-14] a retry that finishes the run writes the one row, not incomplete, with the first attempt's work", async () => {
    const job = fakeJob();
    await expect(attempt(job, failing(counts))).rejects.toThrow("x");
    await attempt(job, () => Promise.resolve({ ...counts, files: 0 }));
    expect(mocks.auditAs).toHaveBeenCalledTimes(1);
    expect(mocks.auditAs.mock.calls[0]?.[1]).toEqual({
      action: "system.sweep",
      entity: "data_requests",
      meta: { job: "deletions-backstop", ...counts },
    });
  });

  it("[P5-14] earlier work is on record when the last attempt dies of something else, or can't be kept for it", async () => {
    const job = fakeJob();
    await expect(attempt(job, failing(counts))).rejects.toThrow("x");
    job.attemptsMade = 2;
    await expect(attempt(job, () => Promise.reject(new Error("database down")))).rejects.toThrow(
      "database down",
    );
    expect(mocks.auditAs).toHaveBeenCalledTimes(1);
    expect(mocks.auditAs.mock.calls[0]?.[1]).toMatchObject({
      meta: { files: 3, incomplete: true },
    });

    const lost = fakeJob();
    lost.updateProgress.mockRejectedValueOnce(new Error("redis down"));
    await expect(attempt(lost, failing(counts))).rejects.toThrow("x");
    expect(mocks.auditAs).toHaveBeenCalledTimes(2);
  });
});
