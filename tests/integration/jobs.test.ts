import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, failedJobs, jobHeartbeats } from "@/server/db/schema";
import { createRedis } from "@/server/jobs/connection";
import { timedSweep } from "@/server/jobs/handlers";
import { closeQueues, EnqueueInTransactionError, enqueue, getQueue } from "@/server/jobs/queues";
import { REDACTED } from "@/server/jobs/redact";
import { registerSchedules, SCHEDULE_TZ, type ScheduleDef } from "@/server/jobs/scheduler";
import {
  createQueueWorker,
  type Processor,
  type RecordFailure,
  startWorkers,
  UNKNOWN_JOB_GRACE_MS,
} from "@/server/jobs/worker";
import { SweepIncomplete } from "@/server/ops/sweeps";
import { transaction } from "@/server/repos/_base";
import { recordFailedJob } from "@/server/repos/jobs";
import type { Job } from "bullmq";

const open: { close: () => Promise<void> }[] = [];

function worker(queue: string, processor: Processor, concurrency = 1): void {
  const { worker: w, connection } = createQueueWorker(queue, processor, { concurrency });
  open.push({
    close: async () => {
      await w.close();
      await connection.quit();
    },
  });
}

async function waitFor<T>(
  probe: () => Promise<T | undefined | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

const stateOf = async (queue: string, id: string): Promise<string | undefined> =>
  (await getQueue(queue).getJob(id))?.getState();

const fast = { attempts: 3, backoff: { type: "exponential", delay: 100 } } as const;

afterEach(async () => {
  await Promise.all(open.splice(0).map((o) => o.close()));
});

afterAll(async () => {
  await closeQueues();
});

describe("[P0-04] enqueue", () => {
  it("processes a registry job end to end (scheduled:heartbeat writes its last-run time)", async () => {
    await getQueue("scheduled").obliterate({ force: true });
    const id = await enqueue("scheduled", "heartbeat", {});
    const running = startWorkers(["scheduled"]);
    open.push(running);
    await waitFor(async () => (await stateOf("scheduled", id)) === "completed");
    const [row] = await db()
      .select()
      .from(jobHeartbeats)
      .where(eq(jobHeartbeats.name, "scheduled:heartbeat"));
    expect(Date.now() - (row?.lastRunAt.getTime() ?? 0)).toBeLessThan(30_000);
  });

  it("refuses to enqueue inside a transaction (jobs only after commit)", async () => {
    await expect(
      transaction(systemScope("test: enqueue inside a transaction"), () =>
        enqueue("scheduled", "heartbeat", {}),
      ),
    ).rejects.toBeInstanceOf(EnqueueInTransactionError);
  });

  it("validates the payload against the registry schema", async () => {
    await expect(
      enqueue("scheduled", "heartbeat", { unexpected: true } as unknown as Record<string, never>),
    ).rejects.toThrow();
  });

  it("is idempotent with a jobId", async () => {
    const queue = `t-${newId()}`;
    const a = await getQueue(queue).add("x", {}, { jobId: "same" });
    const b = await getQueue(queue).add("x", {}, { jobId: "same" });
    expect(a.id).toBe(b.id);
    expect(await getQueue(queue).getJobCountByTypes("waiting")).toBe(1);
  });
});

describe("[P0-04] durability and shutdown", () => {
  it("jobs enqueued while no worker runs are processed after a (re)start", async () => {
    const queue = `t-${newId()}`;
    const seen: string[] = [];
    worker(queue, async (job) => {
      seen.push(String((job.data as { n: number }).n));
    });
    await Promise.all(open.splice(0).map((o) => o.close())); // worker stopped
    const ids = await Promise.all(
      [1, 2, 3].map(async (n) => (await getQueue(queue).add("n", { n })).id ?? ""),
    );
    expect(await getQueue(queue).getJobCountByTypes("waiting")).toBe(3);
    worker(queue, async (job) => {
      seen.push(String((job.data as { n: number }).n));
    });
    await waitFor(async () => {
      const states = await Promise.all(ids.map((id) => stateOf(queue, id)));
      return states.every((s) => s === "completed");
    });
    expect(seen.sort()).toEqual(["1", "2", "3"]);
  });

  it("close() waits for in-flight jobs instead of dropping them", async () => {
    const queue = `t-${newId()}`;
    let finished = false;
    worker(queue, async () => {
      await new Promise((r) => setTimeout(r, 800));
      finished = true;
    });
    const job = await getQueue(queue).add("slow", {});
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "active");
    await Promise.all(open.splice(0).map((o) => o.close()));
    expect(finished).toBe(true);
    expect(await stateOf(queue, job.id ?? "")).toBe("completed");
  });
});

describe("[P0-04] crash recovery", () => {
  it("a job held by a crashed worker is picked up again by the next worker (stalled-job recovery)", async () => {
    const queue = `t-${newId()}`;
    const timings = { concurrency: 1, lockDuration: 1_000, stalledInterval: 500 };
    const crashed = createQueueWorker(queue, () => new Promise(() => {}), timings); // hangs forever
    const job = await getQueue(queue).add("survivor", {}, { attempts: 3 });
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "active");
    await crashed.worker.close(true); // force: no waiting, lock not released, like a killed process
    await crashed.connection.quit();
    let ranAgain = false;
    const next = createQueueWorker(
      queue,
      async () => {
        ranAgain = true;
      },
      timings,
    );
    open.push({
      close: async () => {
        await next.worker.close();
        await next.connection.quit();
      },
    });
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "completed", 15_000);
    expect(ranAgain).toBe(true);
  });
});

describe("[P0-04] retries and dead letters", () => {
  it("retries with exponential backoff and succeeds without a dead letter", async () => {
    const queue = `t-${newId()}`;
    const attemptsAt: number[] = [];
    worker(queue, async () => {
      attemptsAt.push(Date.now());
      if (attemptsAt.length < 3) throw new Error("transient");
    });
    const job = await getQueue(queue).add("flaky", {}, fast);
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "completed");
    expect(attemptsAt).toHaveLength(3);
    const [a, b, c] = attemptsAt as [number, number, number];
    expect(b - a).toBeGreaterThanOrEqual(90); // 100 ms
    expect(c - b).toBeGreaterThanOrEqual(190); // 200 ms (exponential)
    expect(await db().select().from(failedJobs).where(eq(failedJobs.queue, queue))).toEqual([]);
  });

  it("[P5-14] a sweep failing part-way on all 3 attempts leaves one audit row with everything it did", async () => {
    const queue = `t-${newId()}`;
    // A count no other run has, so the row is found whatever else the sweep wrote.
    const files = 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
    let attempts = 0;
    worker(queue, (job: Job) => {
      attempts++;
      const counts = { erased: 1, refused: 0, overdue: 0, files: attempts === 1 ? files : 0 };
      return timedSweep(
        "deletions-backstop",
        () => Promise.reject(new SweepIncomplete("part-way", counts)),
        job,
      );
    });
    const job = await getQueue(queue).add("sweep", {}, fast);
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "failed");
    expect(attempts).toBe(3);
    const rows = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "system.sweep"),
          sql`${auditLogs.meta}->>'files' = ${String(files)}`,
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toMatchObject({ erased: 3, files, incomplete: true });
  });

  it("a job failing 3 times lands in failed_jobs with a redacted payload", async () => {
    const queue = `t-${newId()}`;
    let attempts = 0;
    worker(queue, async (job: Job) => {
      attempts++;
      throw new Error(`cannot email ${(job.data as { email: string }).email}`);
    });
    const job = await getQueue(queue).add(
      "doomed",
      { userId: "u-1", email: "jo@example.co.uk" },
      fast,
    );
    const [row] = await waitFor(async () => {
      const rows = await db().select().from(failedJobs).where(eq(failedJobs.queue, queue));
      return rows.length > 0 ? rows : undefined;
    });
    expect(attempts).toBe(3);
    expect(row).toMatchObject({
      jobName: "doomed",
      jobId: job.id,
      attempts: 3,
      payload: { userId: "u-1", email: REDACTED },
      resolvedAt: null,
    });
    expect(row?.error).toContain("cannot email");
    expect(row?.error).not.toContain("jo@example.co.uk");
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "failed");
  });

  it("a job that stalls past the limit (worker crashed twice) is dead-lettered although no processor finished", async () => {
    const queue = `t-${newId()}`;
    const timings = { concurrency: 1, lockDuration: 500, stalledInterval: 250 };
    const job = await getQueue(queue).add("crashy", { userId: "u-1" }, { attempts: 3 });
    const crashWhileHolding = async (): Promise<void> => {
      let started = false;
      const doomed = createQueueWorker(
        queue,
        () => {
          started = true;
          return new Promise(() => {}); // hangs: the process "dies" holding the job
        },
        timings,
      );
      await waitFor(async () => started);
      await doomed.worker.close(true); // force: lock not released, like a killed process
      await doomed.connection.quit();
    };
    await crashWhileHolding();
    await crashWhileHolding(); // second stall exceeds maxStalledCount (1)
    let ranAgain = false;
    const next = createQueueWorker(
      queue,
      async () => {
        ranAgain = true;
      },
      timings,
    );
    open.push({
      close: async () => {
        await next.worker.close();
        await next.connection.quit();
      },
    });
    const [row] = await waitFor(async () => {
      const rows = await db().select().from(failedJobs).where(eq(failedJobs.queue, queue));
      return rows.length > 0 ? rows : undefined;
    });
    expect(ranAgain).toBe(false);
    expect(row).toMatchObject({ jobName: "crashy", jobId: job.id, payload: { userId: "u-1" } });
    expect(row?.error).toMatch(/stalled more than allowable limit/);
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "failed");
  });

  it("a dead letter survives a failing DB write on the final attempt and keeps the original error", async () => {
    const queue = `t-${newId()}`;
    let writes = 0;
    const flakyRecord: RecordFailure = async (scope, row) => {
      writes++;
      if (writes === 1) throw new Error("Connection terminated unexpectedly");
      await recordFailedJob(scope, row);
    };
    const { worker: w, connection } = createQueueWorker(
      queue,
      async () => {
        throw new Error("smtp refused");
      },
      { concurrency: 1, recordFailure: flakyRecord },
    );
    open.push({
      close: async () => {
        await w.close();
        await connection.quit();
      },
    });
    const job = await getQueue(queue).add("doomed", {}, { attempts: 1 });
    const [row] = await waitFor(async () => {
      const rows = await db().select().from(failedJobs).where(eq(failedJobs.queue, queue));
      return rows.length > 0 ? rows : undefined;
    });
    expect(writes).toBe(2);
    expect(row).toMatchObject({ jobName: "doomed", jobId: job.id, attempts: 1 });
    expect(row?.error).toContain("smtp refused");
    expect(row?.error).not.toContain("Connection terminated");
    await waitFor(async () => (await stateOf(queue, job.id ?? "")) === "failed");
    expect((await getQueue(queue).getJob(job.id ?? ""))?.failedReason).toBe("smtp refused");
  });

  it("a malformed registry payload is dead-lettered at once (no pointless retries)", async () => {
    await getQueue("scheduled").obliterate({ force: true });
    const job = await getQueue("scheduled").add("heartbeat", { junk: 1 }, fast);
    open.push(startWorkers(["scheduled"]));
    const [row] = await waitFor(async () => {
      const rows = await db()
        .select()
        .from(failedJobs)
        .where(and(eq(failedJobs.queue, "scheduled"), eq(failedJobs.jobId, job.id ?? "")));
      return rows.length > 0 ? rows : undefined;
    });
    expect(row?.attempts).toBe(1);
    expect(row?.error).toMatch(/Invalid payload/);
  });
});

describe("[P0-04] scheduler", () => {
  it("registers schedules idempotently in Europe/London; removes only retired ones (CR-L2)", async () => {
    await getQueue("scheduled").obliterate({ force: true });
    const extra: ScheduleDef = {
      id: "probe",
      queue: "scheduled",
      name: "heartbeat",
      pattern: "0 6 * * *",
      data: {},
    };
    await registerSchedules();
    await registerSchedules(); // restart: must not double-register
    const keys = async (): Promise<string[]> =>
      (await getQueue("scheduled").getJobSchedulers()).map((s) => s.key).sort();
    expect(await keys()).toEqual([
      "account-recoveries",
      "announcements-send",
      "audit-export",
      "audit-verify",
      "broadcasts-send",
      "complaints-due",
      "customer-exports-sweep",
      "deletions-backstop",
      "dsar-exports-sweep",
      "failed-jobs-stuck",
      "fraud-device",
      "heartbeat",
      "integrity-check",
      "monthly-recap",
      "offer-reminders",
      "outbox-sweep",
      "partitions-ensure",
      "plan-states",
      "points-expiry",
      "provider-usage",
      "requests-expire",
      "requests-remind",
      "retention",
      "shops-archive",
      "staff-invites-sweep",
      "suggestions-birthday",
      "suggestions-winback",
      "top-spenders",
      "uploads-sweep",
      "weekly-owner-email",
    ]);
    const PATTERNS: Record<string, string> = {
      "account-recoveries": "7,22,37,52 * * * *", // P2-13: every 15 minutes
      "announcements-send": "* * * * *", // P3-08: every minute
      "audit-export": "12 * * * *", // P5-07: hourly at :12 (past the 5-minute margin)
      "audit-verify": "40 5 * * *", // P5-07: daily, 05:40 UK
      "broadcasts-send": "* * * * *", // P4-09: every minute
      "complaints-due": "20 8 * * *", // P5-01: daily, 08:20 UK
      "customer-exports-sweep": "41 * * * *", // P2-03: hourly
      "deletions-backstop": "49 * * * *", // P5-01: hourly
      "dsar-exports-sweep": "43 * * * *", // P2-13: hourly
      "failed-jobs-stuck": "29 * * * *", // P2-15: hourly
      "fraud-device": "*/5 * * * *", // P4-08: rules 6 and 6b, every 5 minutes
      heartbeat: "* * * * *",
      "integrity-check": "0 4 * * *", // P1-17: daily
      "monthly-recap": "0 9 1 * *", // P3-12: monthly, the 1st
      "offer-reminders": "*/10 * * * *", // P3-06
      "outbox-sweep": "* * * * *",
      "partitions-ensure": "17 3 * * *", // P1-10: daily
      "plan-states": "0 7 * * *", // P2-10: daily
      "points-expiry": "0 3 * * *", // P1-13: daily
      "provider-usage": "17 * * * *", // P5-12: hourly
      "requests-expire": "*/5 * * * *", // P1-11
      "requests-remind": "*/5 * * * *", // P1-11
      retention: "15 4 * * *", // P2-13: daily
      "shops-archive": "45 3 * * *", // P2-12: daily
      "staff-invites-sweep": "47 * * * *", // P2-04: hourly
      "suggestions-birthday": "0 6 * * *", // P3-10: daily
      "suggestions-winback": "30 6 * * *", // P3-10: daily
      "top-spenders": "30 3 * * *", // P2-03: daily
      "uploads-sweep": "53 * * * *", // P2-05: hourly
      "weekly-owner-email": "0 9 * * 1", // P3-12: Mondays
    };
    for (const s of await getQueue("scheduled").getJobSchedulers())
      expect(s).toMatchObject({ pattern: PATTERNS[s.key], tz: SCHEDULE_TZ });

    const base = await import("@/server/jobs/scheduler");
    // A newer release registered "probe"; this (older) code doesn't know it and must not delete it.
    await registerSchedules([...base.SCHEDULES, extra]);
    const older = await registerSchedules();
    expect(older).toMatchObject({ removed: [], unknown: ["probe"] });
    expect(await keys()).toEqual([
      "account-recoveries",
      "announcements-send",
      "audit-export",
      "audit-verify",
      "broadcasts-send",
      "complaints-due",
      "customer-exports-sweep",
      "deletions-backstop",
      "dsar-exports-sweep",
      "failed-jobs-stuck",
      "fraud-device",
      "heartbeat",
      "integrity-check",
      "monthly-recap",
      "offer-reminders",
      "outbox-sweep",
      "partitions-ensure",
      "plan-states",
      "points-expiry",
      "probe",
      "provider-usage",
      "requests-expire",
      "requests-remind",
      "retention",
      "shops-archive",
      "staff-invites-sweep",
      "suggestions-birthday",
      "suggestions-winback",
      "top-spenders",
      "uploads-sweep",
      "weekly-owner-email",
    ]);
    // Retired in code: removed.
    const retired = await registerSchedules(base.SCHEDULES, ["probe"]);
    expect(retired).toMatchObject({ removed: ["probe"], unknown: [] });
    expect(await keys()).toEqual([
      "account-recoveries",
      "announcements-send",
      "audit-export",
      "audit-verify",
      "broadcasts-send",
      "complaints-due",
      "customer-exports-sweep",
      "deletions-backstop",
      "dsar-exports-sweep",
      "failed-jobs-stuck",
      "fraud-device",
      "heartbeat",
      "integrity-check",
      "monthly-recap",
      "offer-reminders",
      "outbox-sweep",
      "partitions-ensure",
      "plan-states",
      "points-expiry",
      "provider-usage",
      "requests-expire",
      "requests-remind",
      "retention",
      "shops-archive",
      "staff-invites-sweep",
      "suggestions-birthday",
      "suggestions-winback",
      "top-spenders",
      "uploads-sweep",
      "weekly-owner-email",
    ]);
    // One next run per schedule, never two (BullMQ keeps each scheduler's next job delayed).
    expect(await getQueue("scheduled").getJobCountByTypes("delayed")).toBe(base.SCHEDULES.length);
    await expect(registerSchedules(base.SCHEDULES, ["heartbeat"])).rejects.toThrow(
      /both defined and retired/,
    );
  });

  it("[P5-12] a newer release's schedule fires after a rollback: completed as skipped, no failed job (fu-A-p512host G)", async () => {
    const queue = getQueue("scheduled");
    await queue.obliterate({ force: true });
    // As a newer release registered it.
    const first = await queue.upsertJobScheduler(
      "from-a-newer-release",
      { every: 1_000 },
      { name: "newer-job", data: { v: 1, data: {} } },
    );
    // Its run has waited longer than the grace hour (BullMQ sets the timestamp itself, so it is aged in Redis).
    const redis = createRedis("worker");
    await redis.hset(
      queue.toKey(first.id ?? ""),
      "timestamp",
      Date.now() - UNKNOWN_JOB_GRACE_MS - 60_000,
    );
    await redis.quit();
    open.push(startWorkers(["scheduled"]));
    const done = await waitFor(async () =>
      (await queue.getJobs(["completed"])).find((j) => j.name === "newer-job"),
    );
    await queue.removeJobScheduler("from-a-newer-release");
    expect(done.repeatJobKey).toBe("from-a-newer-release");
    expect(done.returnvalue).toEqual({ skipped: "unknown_schedule" });
    expect(await db().select().from(failedJobs).where(eq(failedJobs.jobName, "newer-job"))).toEqual(
      [],
    );
  });

  it("[fix-qa-1212] a restart while a schedule's run is already taken still starts (KI-247)", async () => {
    // CI 48987726465: the worker registers schedules after its workers start, so a run that fired at the
    // boundary is already taken (active or done, not delayed) while the upsert, a moment earlier by its own
    // clock, computes that same run's slot. BullMQ refuses with SchedulerJobIdCollision (-10) and the worker
    // died with worker.start_failed. Every second here, so the slot is under a second away.
    const queue = getQueue("scheduled");
    await queue.obliterate({ force: true });
    const defs: ScheduleDef[] = [
      { id: "race", queue: "scheduled", name: "heartbeat", pattern: "* * * * * *", data: {} },
    ];
    // Start just after a second boundary, so the next slot is ~950 ms away whatever the timing.
    await new Promise((resolve) => setTimeout(resolve, 1_050 - (Date.now() % 1_000)));
    await registerSchedules(defs);
    const slot = (await queue.getJobScheduler("race"))?.next ?? 0;
    expect(slot).toBeGreaterThan(Date.now());
    // The run at `slot` is taken: out of the delayed set, its job still there (what an active run looks like).
    const redis = createRedis("producer");
    try {
      if (redis.status !== "ready") await new Promise((resolve) => redis.once("ready", resolve));
      expect(await redis.zrem(queue.toKey("delayed"), `repeat:race:${String(slot)}`)).toBe(1);
    } finally {
      redis.disconnect();
    }

    const again = await registerSchedules(defs);
    expect(again.upserted).toEqual(["race"]);
    expect((await queue.getJobScheduler("race"))?.next ?? 0).toBeGreaterThan(slot);
    expect(await queue.getJob(`repeat:race:${String(slot)}`)).toBeDefined();
    await queue.obliterate({ force: true });
  });

  it("[fix-qa-1212] any other upsert failure still stops the start at once (KI-247)", async () => {
    const queue = getQueue("scheduled");
    const defs: ScheduleDef[] = [
      { id: "bad", queue: "scheduled", name: "heartbeat", pattern: "not a cron", data: {} },
    ];
    const started = Date.now();
    await expect(registerSchedules(defs)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1_000);
    await queue.obliterate({ force: true });
  });
});
