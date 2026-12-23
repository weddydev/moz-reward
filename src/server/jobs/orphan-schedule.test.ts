import { DelayedError, type Job, UnrecoverableError } from "bullmq";
import { describe, expect, it, vi } from "vitest";
import { SCHEDULES } from "./scheduler";
import { jobProcessor, UNKNOWN_JOB_GRACE_MS } from "./worker";

/**
 * fu-A-p512host G: a rollback leaves the newer release's schedules in Redis on purpose (a rolling deploy has both
 * releases running), and they fire into a worker that has never heard of them. Only that case is skipped with a
 * warning: anything this release knows, by job name or by schedule id, still ends in the dead-letter table.
 */
const none = (): undefined => undefined;
const outbox = { facts: vi.fn(), markCompleted: vi.fn(), markDeferred: vi.fn() };
const fake = (over: Partial<Record<"name" | "repeatJobKey", string>> & { ageMs?: number }) => {
  const moveToDelayed = vi.fn(() => Promise.resolve());
  const job = {
    id: "repeat:x:1",
    name: over.name ?? "from-a-newer-release",
    ...(over.repeatJobKey === undefined ? {} : { repeatJobKey: over.repeatJobKey }),
    timestamp: Date.now() - (over.ageMs ?? UNKNOWN_JOB_GRACE_MS + 60_000),
    data: { v: 1, data: {} },
    moveToDelayed,
  };
  return { job: job as unknown as Job, moveToDelayed };
};
const run = (queue: string, job: Job): Promise<unknown> =>
  Promise.resolve(jobProcessor(queue, none, outbox)(job, "token"));

describe("[P5-12] a schedule left by a newer release after a rollback (fu-A-p512host G)", () => {
  it("[P5-12] unknown name and unknown schedule id: completes as skipped once the grace hour is over", async () => {
    const { job } = fake({ repeatJobKey: "a-newer-schedule" });
    await expect(run("scheduled", job)).resolves.toEqual({ skipped: "unknown_schedule" });
  });

  it("[P5-12] inside the grace hour it still waits for a newer worker", async () => {
    const { job, moveToDelayed } = fake({ repeatJobKey: "a-newer-schedule", ageMs: 1_000 });
    await expect(run("scheduled", job)).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "a known job name whose handler is missing",
      "scheduled",
      { name: "heartbeat", repeatJobKey: "a-newer-schedule" },
    ],
    [
      "one of this release's own schedules under an unknown job name",
      "scheduled",
      { repeatJobKey: SCHEDULES[0]?.id ?? "" },
    ],
    ["a job no schedule created", "scheduled", {}],
    ["another queue", "email", { repeatJobKey: "a-newer-schedule" }],
  ])("[P5-12] %s is still dead-lettered", async (_what, queue, over) => {
    await expect(run(queue, fake(over).job)).rejects.toThrow(UnrecoverableError);
  });
});
