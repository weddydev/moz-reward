import { beforeEach, describe, expect, it, vi } from "vitest";
import { SweepIncomplete } from "@/server/ops/sweeps";
import { timedSweep } from "./handlers";

const mocks = vi.hoisted(() => ({ auditAs: vi.fn(), recordHeartbeat: vi.fn() }));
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
});
