import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import { type AdminScope, mintAdminScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { auditLogs, failedJobs, integrityIssues, outbox } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import {
  RETRY_ERASED_NOTE,
  RETRY_UNAVAILABLE_NOTE,
  runFailedJobAction,
} from "@/server/jobs/failed-job-action";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { createQueueWorker, onJobCompleted } from "@/server/jobs/worker";
import { transaction, withScope } from "@/server/repos/_base";
import {
  readFailedJobsPage,
  RETRY_STUCK_NOTE,
  returnStuckRetries,
} from "@/server/repos/failed-jobs";
import {
  decodeFailedJobsCursor,
  encodeFailedJobsCursor,
  readSystemPage,
  requestFailedJobAction,
  SYSTEM_MESSAGES,
} from "@/server/services/system-page";
import { seedFailedJobs } from "@/server/testing/admin-team";
import { makeAdmin, makeUser } from "../fixtures/factories";
import type { Job } from "bullmq";

/**
 * P2-15 step D (plan docs/phases/P2-15-plan.md §4, §11; design check MEDIUM 6, LOW 6): the failed-job state machine
 * behind the System page. The owner's retry / discard through the moz_ops_admin definer (audit + outbox in one
 * transaction), the worker's replay-safe action (`resetAttemptsMade: false`, expired job → note), the completed hook
 * and the re-failure (retry_count kept, attempts up), the hourly stuck-row step (6 h ± 1 min), each worker outcome
 * audited as the system, and the walls (owner only; moz_app never reads the table).
 */

const SYSTEM = systemScope("P2-15 failed-job tests");
const HOUR = 60 * 60_000;
const open: { close: () => Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((o) => o.close()));
});
afterAll(async () => {
  await closeQueues();
});

async function admin(role: AdminRole): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** A dead letter straight into the table (as the owner), `failed` unless told otherwise. */
async function deadLetter(over: Partial<typeof failedJobs.$inferInsert> = {}): Promise<string> {
  const [row] = await db()
    .insert(failedJobs)
    .values({
      queue: `t-${newId()}`,
      jobName: "doomed",
      jobId: newId(),
      payload: { v: 1 },
      error: "Error: smtp refused",
      attempts: 3,
      ...over,
    })
    .returning({ id: failedJobs.id });
  return row?.id ?? "";
}

const rowOf = async (id: string) =>
  (await db().select().from(failedJobs).where(eq(failedJobs.id, id)))[0];

/** Every mail job whose run makes a new link into a staff or admin account. */
const ACCOUNT_LINK_JOBS = [
  "shop-activated",
  "staff-invite",
  "admin-invite",
  "staff-second-factor-link",
  "password-reset-link",
  "password-reset-admin-link",
] as const;

const queuedFor = async (id: string): Promise<number> =>
  (
    await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(sql`${outbox.payload}::text LIKE ${`%${id}%`}`)
  ).length;

const auditsFor = async (id: string) =>
  (
    await db()
      .select({ action: auditLogs.action, actorRole: auditLogs.actorRole, meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.entity, "failed_job"), eq(auditLogs.entityId, id)))
      .orderBy(auditLogs.at)
  ).map((r) => ({ action: r.action, actorRole: r.actorRole, meta: r.meta }));

async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    return { code: pgError(err).code ?? "THROWN" };
  }
  return {};
}

async function waitFor<T>(probe: () => Promise<T | undefined | false>, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A real BullMQ job that fails once on a queue of its own (attempts 1), dead-lettered by the worker. */
async function failOnce(succeedOnRetry: boolean): Promise<{ id: string; queue: string }> {
  const queue = `t-${newId()}`;
  let runs = 0;
  const { worker, connection } = createQueueWorker(
    queue,
    async () => {
      runs++;
      if (runs === 1 || !succeedOnRetry) throw new Error(`run ${String(runs)} failed`);
      return { ok: true };
    },
    { concurrency: 1 },
  );
  open.push({
    close: async () => {
      await worker.close();
      await connection.quit();
    },
  });
  const job = await getQueue(queue).add("flaky", { n: 1 }, { attempts: 1 });
  const row = await waitFor(async () => {
    const [r] = await db()
      .select({ id: failedJobs.id })
      .from(failedJobs)
      .where(and(eq(failedJobs.queue, queue), eq(failedJobs.jobId, job.id ?? "")));
    return r;
  });
  await waitFor(async () => (await getQueue(queue).getJob(job.id ?? ""))?.isFailed());
  return { id: row.id, queue };
}

describe("[P2-15] failed jobs: the owner's request (definer, audit, outbox)", () => {
  it("retry moves failed → retrying (retry_count + 1) with its audit row and the worker's outbox row in one transaction", async () => {
    const owner = await admin("owner");
    // A real queue name: the audit scrubber masks digit runs, and a random test queue name can hold one.
    const id = await deadLetter({ queue: "email" });
    expect(
      await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "203.0.113.9" }),
    ).toEqual({
      status: "retrying",
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "retrying", retryCount: 1, resolvedBy: owner.userId });
    expect(row?.retryingSince).toBeInstanceOf(Date);
    expect(await auditsFor(id)).toEqual([
      {
        action: "job.retry",
        actorRole: "admin:owner",
        meta: { queue: row?.queue, job: "doomed", retryCount: 1 },
      },
    ]);
    const [queued] = await db()
      .select({
        queue: outbox.queue,
        jobName: outbox.jobName,
        payload: outbox.payload,
        kind: outbox.scopeKind,
      })
      .from(outbox)
      .where(sql`${outbox.payload}->'data'->>'failedJobId' = ${id}`);
    expect(queued).toMatchObject({
      queue: "scheduled",
      jobName: "failed-job-action",
      kind: "admin",
      payload: { v: 1, data: { failedJobId: id, action: "retry", retryCount: 1 } },
    });
  });

  it("discard only from failed: a retrying, succeeded or discarded row is refused with its message", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "discard", ip: "x" });
    expect(await rowOf(id)).toMatchObject({ status: "discarded", resolvedBy: owner.userId });
    expect((await rowOf(id))?.resolvedAt).toBeInstanceOf(Date);
    expect(
      await refusal(() =>
        requestFailedJobAction(owner, { failedJobId: id, action: "discard", ip: "x" }),
      ),
    ).toEqual({
      code: "CONFLICT",
      message: SYSTEM_MESSAGES.alreadyDiscarded,
    });
    for (const status of ["retrying", "succeeded"] as const) {
      const other = await deadLetter({ status, retryCount: 1 });
      for (const action of ["discard", "retry"] as const) {
        expect(
          await refusal(() =>
            requestFailedJobAction(owner, { failedJobId: other, action, ip: "x" }),
          ),
          `${status} ${action}`,
        ).toEqual({ code: "CONFLICT", message: SYSTEM_MESSAGES.alreadyRetried });
      }
      expect((await rowOf(other))?.status).toBe(status);
    }
    expect(await auditsFor(id)).toHaveLength(1);
    expect(
      await refusal(() =>
        requestFailedJobAction(owner, { failedJobId: newId(), action: "retry", ip: "x" }),
      ),
    ).toEqual({ code: "NOT_FOUND", message: SYSTEM_MESSAGES.notFound });
  });

  it("an erased payload can't be retried (M6), only discarded", async () => {
    const owner = await admin("owner");
    const id = await deadLetter({ payload: { redacted: "erasure" }, error: "[redacted]" });
    expect(
      await refusal(() =>
        requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" }),
      ),
    ).toEqual({
      code: "CONFLICT",
      message: SYSTEM_MESSAGES.erased,
    });
    expect(await rowOf(id)).toMatchObject({ status: "failed", retryCount: 0 });
    expect(await auditsFor(id)).toEqual([]);
    await requestFailedJobAction(owner, { failedJobId: id, action: "discard", ip: "x" });
    expect((await rowOf(id))?.status).toBe("discarded");
  });

  it.each(ACCOUNT_LINK_JOBS)(
    "[P5-14] retrying email:%s takes a step-up for that job, used once",
    async (jobName) => {
      const owner = await admin("owner");
      const id = await deadLetter({ queue: "email", jobName });
      const other = await deadLetter({ queue: "email", jobName });
      const sessionId = newId();
      const retry = (failedJobId: string, session: string | undefined = sessionId) =>
        requestFailedJobAction(owner, {
          failedJobId,
          action: "retry",
          ip: "x",
          sessionId: session,
        });
      const grant = (over: { retryJobId?: string; sessionId?: string } = {}) =>
        storeStepUpGrant({
          sessionId,
          userId: owner.userId,
          retryJobId: id,
          purpose: "jobs-retry",
          ...over,
        });

      // No grant, another job's, or another session's: nothing moves, nothing is queued or audited.
      await grant({ retryJobId: other });
      await grant({ sessionId: newId() });
      expect(await refusal(() => retry(id))).toMatchObject({ code: "MFA_REQUIRED" });
      expect(await rowOf(id)).toMatchObject({ status: "failed", retryCount: 0 });
      expect(await auditsFor(id)).toEqual([]);
      expect(await queuedFor(id)).toBe(0);

      await grant();
      expect(await retry(id)).toEqual({ status: "retrying" });
      expect(await queuedFor(id)).toBe(1);
      expect((await auditsFor(id)).map((a) => a.action)).toEqual(["job.retry"]);

      // The grant is used up: the same job, failed again, asks again.
      await db().update(failedJobs).set({ status: "failed" }).where(eq(failedJobs.id, id));
      expect(await refusal(() => retry(id))).toMatchObject({ code: "MFA_REQUIRED" });
    },
  );

  it("[P5-14] discarding such a job, and retrying any other, takes no step-up; a retry with no session asks to sign in again", async () => {
    const owner = await admin("owner");
    const act = (failedJobId: string, action: "retry" | "discard", sessionId?: string) =>
      requestFailedJobAction(owner, { failedJobId, action, ip: "x", sessionId });
    const link = await deadLetter({ queue: "email", jobName: "admin-invite" });
    expect(await refusal(() => act(link, "retry"))).toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(await act(link, "discard", newId())).toEqual({ status: "discarded" });
    const mail = await deadLetter({ queue: "email", jobName: "invoice-issued" });
    expect(await act(mail, "retry", newId())).toEqual({ status: "retrying" });
  });

  it("owner only: support, moderator and finance are refused by the service and by the definer; moz_app can't read the table", async () => {
    const id = await deadLetter();
    for (const role of ["support", "moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(
        await refusal(() =>
          requestFailedJobAction(scope, { failedJobId: id, action: "retry", ip: "x" }),
        ),
      ).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await refusal(() => readSystemPage(scope, undefined))).toMatchObject({
        code: "FORBIDDEN",
      });
      for (const call of [
        sql`SELECT * FROM public.failed_job_request(${id}::uuid, 'retry')`,
        sql`SELECT * FROM public.failed_jobs_page(NULL, NULL, 10)`,
        sql`SELECT id FROM failed_jobs LIMIT 1`,
      ]) {
        expect(await refusal(() => withScope(scope, (q) => q.execute(call))), role).toEqual({
          code: "42501",
        });
      }
    }
    const owner = await admin("owner");
    expect(
      await refusal(() =>
        withScope(owner, (q) => q.execute(sql`SELECT id FROM failed_jobs LIMIT 1`)),
      ),
    ).toEqual({
      code: "42501",
    });
    expect((await rowOf(id))?.status).toBe("failed");
  });

  it("the page: newest first by (failed_at, id) without duplicates across pages, errors cut to 300 and redacted, erased flagged", async () => {
    const owner = await admin("owner");
    const at = new Date(Date.now() + 24 * HOUR);
    const ids = [
      await deadLetter({ failedAt: at, error: `Error: ${"x".repeat(400)}` }),
      await deadLetter({ failedAt: at, payload: { redacted: "erasure" } }),
      await deadLetter({
        failedAt: new Date(at.getTime() - 1000),
        error: "Error: mail to ada@example.com bounced",
      }),
    ];
    const pages = await transaction(owner, async (tx) => {
      const first = await readFailedJobsPage(owner, tx, null, 2);
      const last = first.at(-1);
      const second = last
        ? await readFailedJobsPage(owner, tx, { at: last.failedAt, id: last.id }, 2)
        : [];
      return [first, second];
    });
    const seen = pages.flat().map((r) => r.id);
    expect(seen.slice(0, 3).sort()).toEqual([...ids].sort());
    expect(new Set(seen).size).toBe(seen.length);
    const byId = new Map(pages.flat().map((r) => [r.id, r]));
    expect(byId.get(ids[0] ?? "")?.error.length).toBeLessThanOrEqual(300);
    expect(byId.get(ids[1] ?? "")?.erased).toBe(true);
    expect(byId.get(ids[2] ?? "")?.error).not.toContain("ada@example.com");
    // The definer never returns more than 50 rows, whatever it is asked for.
    const many = await transaction(owner, (tx) => readFailedJobsPage(owner, tx, null, 500));
    expect(many.length).toBeLessThanOrEqual(50);
  });

  it("the System page read is one admin.read; it shows open integrity issues (counts and the oldest)", async () => {
    const owner = await admin("owner");
    const entityId = newId();
    await db()
      .insert(integrityIssues)
      .values({
        check: "receipt_numbers",
        entity: "shop",
        entityId,
        details: { gap: 1 },
      });
    const page = await readSystemPage(owner, "tampered");
    expect(page.integrity.counts.receipt_numbers ?? 0).toBeGreaterThanOrEqual(1);
    expect(page.integrity.oldest.length).toBeLessThanOrEqual(10);
    const reads = await db()
      .select({ entity: auditLogs.entity, meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "admin.read"), eq(auditLogs.actorId, owner.userId)));
    expect(reads).toEqual([{ entity: "system", meta: { reason: "system" } }]);
  });

  it("[P2-16] Older shows only when an older row exists: exactly one full page has no cursor, one more row has", async () => {
    const owner = await admin("owner");
    await db().delete(failedJobs); // this worker's database: the count below must be exact
    const base = Date.now() - 60 * HOUR;
    for (let i = 0; i < 50; i++) await deadLetter({ failedAt: new Date(base + i * 1000) });
    const full = await readSystemPage(owner, undefined);
    expect(full.failedJobs).toHaveLength(50);
    expect(full.olderCursor).toBeNull();
    await deadLetter({ failedAt: new Date(base - 1000) });
    const more = await readSystemPage(owner, undefined);
    expect(more.failedJobs).toHaveLength(50);
    expect(more.olderCursor).not.toBeNull();
    const older = await readSystemPage(owner, more.olderCursor ?? undefined);
    expect(older.failedJobs).toHaveLength(1);
    expect(older.olderCursor).toBeNull();
  });

  it("[P2-15] the E2E seed returns each job's own id, also for two jobs with the same name (review L-8)", async () => {
    const ids = await seedFailedJobs([
      { jobName: "magic-link", error: "Error: first" },
      { jobName: "magic-link", error: "Error: second", erased: true },
    ]);
    expect(new Set(ids).size).toBe(2);
    const rows = await db()
      .select({ id: failedJobs.id, error: failedJobs.error, payload: failedJobs.payload })
      .from(failedJobs)
      .where(inArray(failedJobs.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids[0] ?? "")?.error).toBe("Error: first");
    expect(byId.get(ids[1] ?? "")).toMatchObject({
      error: "Error: second",
      payload: { redacted: "erasure" },
    });
  });
});

describe("[P2-15] failed jobs: the worker's side (M6, L6)", () => {
  it("a replayed or duplicate outbox row (stale retry_count, wrong action, or a row that moved on) is a no-op", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    const getJob = vi.fn();
    for (const payload of [
      { failedJobId: id, action: "retry" as const, retryCount: 0 },
      { failedJobId: id, action: "retry" as const, retryCount: 2 },
      { failedJobId: id, action: "discard" as const, retryCount: 1 },
      { failedJobId: newId(), action: "retry" as const, retryCount: 1 },
    ]) {
      expect(await runFailedJobAction(SYSTEM, payload, { getJob })).toEqual({ skipped: "stale" });
    }
    expect(getJob).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({ status: "retrying", retryCount: 1 });
  });

  it("retries the BullMQ job with resetAttemptsMade: false; a job already re-queued is left alone", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    const retry = vi.fn(async () => undefined);
    let state = "failed";
    const fake = { getState: async () => state, retry, remove: vi.fn() } as unknown as Job;
    const jobs = { getJob: vi.fn(async () => fake) };
    const payload = { failedJobId: id, action: "retry" as const, retryCount: 1 };
    expect(await runFailedJobAction(SYSTEM, payload, jobs)).toEqual({ done: "retried" });
    expect(retry).toHaveBeenCalledWith("failed", { resetAttemptsMade: false });
    state = "waiting";
    expect(await runFailedJobAction(SYSTEM, payload, jobs)).toEqual({ skipped: "already-queued" });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a job no longer held by the queue goes back to failed with 'discard it', audited as the system", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    const payload = { failedJobId: id, action: "retry" as const, retryCount: 1 };
    expect(await runFailedJobAction(SYSTEM, payload, { getJob: async () => undefined })).toEqual({
      unavailable: true,
    });
    expect(await rowOf(id)).toMatchObject({
      status: "failed",
      retryCount: 1,
      retryingSince: null,
      resolutionNote: RETRY_UNAVAILABLE_NOTE,
    });
    expect((await auditsFor(id)).map((a) => [a.action, a.actorRole])).toEqual([
      ["job.retry", "admin:owner"],
      ["job.retry_unavailable", "system"],
    ]);
    // The same outbox row delivered again finds the row moved on.
    expect(await runFailedJobAction(SYSTEM, payload, { getJob: async () => undefined })).toEqual({
      skipped: "stale",
    });
  });

  it("a row erased after the retry request never re-runs its BullMQ copy: back to failed, 'discard it', audited (FOLLOWUPS P2-15 L-2)", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    // The customer's erasure redacts the row while the retry waits in the outbox (BullMQ still holds the original).
    await db()
      .update(failedJobs)
      .set({ payload: { redacted: "erasure" }, error: "[redacted]" })
      .where(eq(failedJobs.id, id));
    const retry = vi.fn(async () => undefined);
    const fake = { getState: async () => "failed", retry, remove: vi.fn() } as unknown as Job;
    const getJob = vi.fn(async () => fake);
    const payload = { failedJobId: id, action: "retry" as const, retryCount: 1 };
    expect(await runFailedJobAction(SYSTEM, payload, { getJob })).toEqual({ erased: true });
    expect(retry).not.toHaveBeenCalled();
    expect(getJob).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({
      status: "failed",
      retryCount: 1,
      retryingSince: null,
      resolutionNote: RETRY_ERASED_NOTE,
    });
    expect((await auditsFor(id)).map((a) => [a.action, a.actorRole])).toEqual([
      ["job.retry", "admin:owner"],
      ["job.retry_unavailable", "system"],
    ]);
    // Delivered again: the row moved on, still nothing re-run.
    expect(await runFailedJobAction(SYSTEM, payload, { getJob })).toEqual({ skipped: "stale" });
    expect(retry).not.toHaveBeenCalled();
  });

  it("discard removes the failed BullMQ job; one already gone is fine", async () => {
    const owner = await admin("owner");
    const id = await deadLetter();
    await requestFailedJobAction(owner, { failedJobId: id, action: "discard", ip: "x" });
    const remove = vi.fn(async () => undefined);
    const fake = { getState: async () => "failed", remove } as unknown as Job;
    const payload = { failedJobId: id, action: "discard" as const, retryCount: 0 };
    expect(await runFailedJobAction(SYSTEM, payload, { getJob: async () => fake })).toEqual({
      done: "discarded",
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await runFailedJobAction(SYSTEM, payload, { getJob: async () => undefined })).toEqual({
      done: "removed-nothing",
    });
  });

  it("a real retry that fails again: back to failed at once, attempts up, retry_count kept, audited", async () => {
    const owner = await admin("owner");
    const { id } = await failOnce(false);
    const before = await rowOf(id);
    expect(before).toMatchObject({ status: "failed", attempts: 1, retryCount: 0 });
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    expect(
      await runFailedJobAction(SYSTEM, { failedJobId: id, action: "retry", retryCount: 1 }),
    ).toEqual({ done: "retried" });
    const after = await waitFor(async () => {
      const r = await rowOf(id);
      return r?.status === "failed" ? r : undefined;
    });
    expect(after).toMatchObject({
      status: "failed",
      attempts: 2,
      retryCount: 1,
      retryingSince: null,
    });
    expect(after.error).toContain("run 2 failed");
    expect((await auditsFor(id)).map((a) => [a.action, a.actorRole])).toEqual([
      ["job.retry", "admin:owner"],
      ["job.retry_failed_again", "system"],
    ]);
  });

  it("a real retry that completes: the completed hook marks it succeeded, audited", async () => {
    const owner = await admin("owner");
    const { id } = await failOnce(true);
    await requestFailedJobAction(owner, { failedJobId: id, action: "retry", ip: "x" });
    await runFailedJobAction(SYSTEM, { failedJobId: id, action: "retry", retryCount: 1 });
    const after = await waitFor(async () => {
      const r = await rowOf(id);
      return r?.status === "succeeded" ? r : undefined;
    });
    expect(after.resolvedAt).toBeInstanceOf(Date);
    expect((await auditsFor(id)).map((a) => a.action)).toEqual([
      "job.retry",
      "job.retry_succeeded",
    ]);
  });

  it("the completed hook asks only about jobs that failed before, and never throws", async () => {
    const record = vi.fn(async () => true);
    const hook = onJobCompleted("email", record);
    await hook({ id: "1", name: "magic-link", stacktrace: [] });
    await hook({ name: "magic-link", stacktrace: ["Error: x"] });
    expect(record).not.toHaveBeenCalled();
    await hook({ id: "2", name: "magic-link", stacktrace: ["Error: x"] });
    expect(record).toHaveBeenCalledWith("email", "2");
    const failing = onJobCompleted("email", async () => {
      throw new Error("db down");
    });
    await expect(
      failing({ id: "3", name: "magic-link", stacktrace: ["Error: x"] }),
    ).resolves.toBeUndefined();
  });

  it("the hourly step returns a row retrying for 6 h + 1 min to failed; 5 h 59 min stays; each one audited", async () => {
    const now = new Date();
    const stuck = await deadLetter({
      status: "retrying",
      retryCount: 1,
      retryingSince: new Date(now.getTime() - 6 * HOUR - 60_000),
    });
    const fresh = await deadLetter({
      status: "retrying",
      retryCount: 1,
      retryingSince: new Date(now.getTime() - 6 * HOUR + 60_000),
    });
    const res = await returnStuckRetries(SYSTEM, now);
    expect(res.stuck).toBeGreaterThanOrEqual(1);
    expect(await rowOf(stuck)).toMatchObject({
      status: "failed",
      retryCount: 1,
      retryingSince: null,
      resolutionNote: RETRY_STUCK_NOTE,
    });
    expect((await rowOf(fresh))?.status).toBe("retrying");
    expect((await auditsFor(stuck)).map((a) => [a.action, a.actorRole])).toEqual([
      ["job.retry_stuck", "system"],
    ]);
    expect(await auditsFor(fresh)).toEqual([]);
  });
});

describe("[P3-07] the System page's failed-jobs cursor", () => {
  it("[P3-07] a cursor round-trips; a missing, over-long, malformed or impossible one is the first page", () => {
    const row = { failedAt: new Date("2026-12-06T10:11:12.345Z"), id: newId() };
    const raw = encodeFailedJobsCursor(row);
    expect(decodeFailedJobsCursor(raw)).toEqual({ at: row.failedAt, id: row.id });
    for (const bad of [
      undefined,
      "",
      `${raw}${"x".repeat(80)}`,
      "tampered",
      `2026-12-06T10:11:12Z_${"g".repeat(36)}`,
      `2026-13-45T25:61:61Z_${row.id}`,
    ]) {
      expect(decodeFailedJobsCursor(bad)).toBeNull();
    }
  });

  it("[P3-07] 51 dead letters page 50 then 1: the older cursor continues where the first page stopped", async () => {
    const owner = await admin("owner");
    // Far in the future so they are the newest rows in this worker's database; removed again afterwards.
    const base = Date.UTC(2099, 0, 1);
    const ids: string[] = [];
    try {
      for (let i = 0; i < 51; i++)
        ids.push(await deadLetter({ failedAt: new Date(base + i * 1_000) }));
      const newestFirst = [...ids].reverse();
      const first = await readSystemPage(owner, undefined);
      expect(first.failedJobs.map((r) => r.id)).toEqual(newestFirst.slice(0, 50));
      expect(first.olderCursor).toBe(
        encodeFailedJobsCursor({ failedAt: new Date(base + 1_000), id: ids[1] ?? "" }),
      );
      const second = await readSystemPage(owner, first.olderCursor ?? undefined);
      expect(second.failedJobs[0]?.id).toBe(ids[0]);
      expect(second.failedJobs.map((r) => r.id)).not.toContain(ids[1]);
    } finally {
      await db().delete(failedJobs).where(inArray(failedJobs.id, ids));
    }
  });
});
