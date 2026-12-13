import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { consumeStepUp, storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, failedJobs, outbox } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { discardLike, previewDiscardLike } from "@/server/repos/failed-jobs";
import {
  checkDiscardLikeCount,
  discardLikeJobs,
  discardLikeTarget,
  previewDiscardLikeJobs,
  SYSTEM_MESSAGES,
} from "@/server/services/system-page";
import { makeAdmin, makeUser } from "../fixtures/factories";

/**
 * fix-qa-1212 M7 (plan "Security design check"): the System page's "Discard all like this". File-job dead letters
 * with the example's queue, job and exact error, `failed` only, at most the count the owner confirmed with a code
 * (the grant is bound to example, count and the time of the count), none that failed after that time, ≤ 500. One
 * audit row per batch, one replay-safe worker row per job; owner only; never a non-file job.
 */

// The action-level case runs outside a request: no headers, an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const IP = "local";
const MIN = 60_000;

async function admin(role: AdminRole): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

async function deadLetter(o: {
  queue?: string;
  job?: string;
  error: string;
  at?: Date;
  status?: "failed" | "retrying" | "discarded";
}): Promise<string> {
  const [row] = await db()
    .insert(failedJobs)
    .values({
      queue: o.queue ?? "pdf",
      jobName: o.job ?? "kit",
      jobId: newId(),
      payload: { v: 1 },
      error: o.error,
      attempts: 5,
      failedAt: o.at ?? new Date(Date.now() - MIN),
      status: o.status ?? "failed",
    })
    .returning({ id: failedJobs.id });
  return row?.id ?? "";
}

const statusOf = async (ids: string[]) =>
  new Map(
    (
      await db()
        .select({ id: failedJobs.id, status: failedJobs.status })
        .from(failedJobs)
        .where(inArray(failedJobs.id, ids))
    ).map((r) => [r.id, r.status] as const),
  );

const workerRows = async (ids: string[]) =>
  (
    await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "scheduled"),
          eq(outbox.jobName, "failed-job-action"),
          sql`${outbox.payload} -> 'data' ->> 'failedJobId' = ANY(${sql.param(ids)}::text[])`,
        ),
      )
  ).length;

async function appCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

/** The owner typed a right code for exactly this example, count and time. */
async function confirm(owner: AdminScope, exampleId: string, count: number, shownAt: string) {
  const sessionId = `sess-${newId()}`;
  await storeStepUpGrant({
    sessionId,
    userId: owner.userId,
    discardTarget: discardLikeTarget(exampleId, count, shownAt),
    purpose: "jobs-discard",
  });
  return sessionId;
}

describe("[P2-15] Discard all like this (fix-qa-1212 M7)", () => {
  it("counts and discards exactly the failed file jobs with the same queue, job and error; audited once; a worker row per job", async () => {
    const error = `Error: render timeout ${newId()}`;
    const example = await deadLetter({ error });
    const same = await deadLetter({ error });
    const otherError = await deadLetter({ error: `${error} (other)` });
    const otherJob = await deadLetter({ job: "receipt", error });
    const retrying = await deadLetter({ error, status: "retrying" });
    const owner = await admin("owner");

    const preview = await previewDiscardLikeJobs(owner, example);
    expect(preview).toMatchObject({ job: "pdf:kit", count: 2 });
    const sessionId = await confirm(owner, example, preview.count, preview.shownAt);
    expect(
      await discardLikeJobs(owner, { exampleId: example, ...preview, sessionId, ip: IP }),
    ).toEqual({ discarded: 2 });

    const st = await statusOf([example, same, otherError, otherJob, retrying]);
    expect(st.get(example)).toBe("discarded");
    expect(st.get(same)).toBe("discarded");
    expect(st.get(otherError)).toBe("failed");
    expect(st.get(otherJob)).toBe("failed");
    expect(st.get(retrying)).toBe("retrying");
    expect(await workerRows([example, same])).toBe(2);
    const audits = await db()
      .select({ action: auditLogs.action, meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, example), eq(auditLogs.action, "job.discard_like")));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.meta).toMatchObject({ queue: "pdf", job: "kit", count: 2, shown: 2 });
    expect((audits[0]?.meta as { errorHash: string }).errorHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(audits[0]?.meta)).not.toContain("render timeout");
  });

  it("[P4-10] the step-up re-counts first: a count above what matches now is refused before any code is checked (fix-qa-1212-1 security L6)", async () => {
    const error = `Error: recount ${newId()}`;
    const example = await deadLetter({ error });
    await deadLetter({ error });
    const owner = await admin("owner");
    await expect(checkDiscardLikeCount(owner, example, 2)).resolves.toBeUndefined();
    await expect(checkDiscardLikeCount(owner, example, 1)).resolves.toBeUndefined();
    await expect(checkDiscardLikeCount(owner, example, 3)).rejects.toMatchObject({
      code: "CONFLICT",
      message: SYSTEM_MESSAGES.countChanged,
    });
    await expect(checkDiscardLikeCount(owner, example, 500)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await appCode(() => checkDiscardLikeCount(owner, newId(), 1))).toBe("NOT_FOUND");
    const support = await admin("support");
    expect(await appCode(() => checkDiscardLikeCount(support, example, 1))).toBe("FORBIDDEN");
  });

  it("[P4-10] the step-up action refuses a stale count with CONFLICT before the code: a wrong code isn't checked, no grant (A4 security review L4)", async () => {
    const { stepUpForDiscardLikeAction } = await import("@/features/admin/system/actions");
    const error = `Error: recount action ${newId()}`;
    const example = await deadLetter({ error });
    await deadLetter({ error });
    const owner = await admin("owner");
    const sessionId = newId();
    const principal = await loadPrincipal({
      userId: owner.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId,
    });
    const shownAt = new Date(Date.now() - 1_000).toISOString();
    const result = await runAsPrincipal(principal, () =>
      stepUpForDiscardLikeAction({ failedJobId: example, count: 3, shownAt, code: "000000" }),
    );
    // A wrong code that was checked would answer a code error; CONFLICT means it was never looked at.
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    const target = {
      sessionId,
      userId: owner.userId,
      discardTarget: discardLikeTarget(example, 3, shownAt),
      purpose: "jobs-discard" as const,
    };
    expect(await consumeStepUp(target)).toBe(false);
  });

  it("the grant is bound to the count and the time: a grant for 1 can't discard 2; one that failed after the count stays", async () => {
    const error = `Error: bound ${newId()}`;
    const example = await deadLetter({ error });
    await deadLetter({ error });
    const owner = await admin("owner");
    const preview = await previewDiscardLikeJobs(owner, example);
    expect(preview.count).toBe(2);
    // A code typed for 1 job, then a request for 2: refused, nothing changed.
    const forOne = await confirm(owner, example, 1, preview.shownAt);
    expect(
      await appCode(() =>
        discardLikeJobs(owner, { exampleId: example, ...preview, sessionId: forOne, ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    // No grant at all.
    expect(
      await appCode(() =>
        discardLikeJobs(owner, { exampleId: example, ...preview, sessionId: "none", ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    // One that fails after the count was shown is not taken.
    const later = await deadLetter({ error, at: new Date(Date.now() + 0) });
    await db()
      .update(failedJobs)
      .set({ failedAt: new Date(new Date(preview.shownAt).getTime() + 1000) })
      .where(eq(failedJobs.id, later));
    const sessionId = await confirm(owner, example, 2, preview.shownAt);
    expect(
      await discardLikeJobs(owner, { exampleId: example, ...preview, sessionId, ip: IP }),
    ).toEqual({ discarded: 2 });
    expect((await statusOf([later])).get(later)).toBe("failed");
    // The grant is single use.
    expect(
      await appCode(() =>
        discardLikeJobs(owner, { exampleId: example, ...preview, sessionId, ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
  });

  it("the grant's time is one form whatever way the same moment is written (security review L3)", () => {
    const id = newId();
    const one = discardLikeTarget(id, 2, "2026-12-12T10:00:00.000Z");
    expect(discardLikeTarget(id, 2, "2026-12-12T10:00:00Z")).toBe(one);
    expect(discardLikeTarget(id, 2, "2026-12-12T15:30:00+05:30")).toBe(one);
    // A time that isn't one stays as given: it can never match a grant (fails closed).
    expect(discardLikeTarget(id, 2, "not a time")).toBe(`${id}:2:not a time`);
  });

  it("never a non-file job (erasure, DSAR, email…): not found, nothing discarded", async () => {
    const owner = await admin("owner");
    for (const [queue, job] of [
      ["scheduled", "customer-erase"],
      ["exports", "dsar"],
      ["email", "send"],
    ] as const) {
      const example = await deadLetter({ queue, job, error: `Error: ${newId()}` });
      expect(await appCode(() => previewDiscardLikeJobs(owner, example)), job).toBe("NOT_FOUND");
      const shownAt = new Date(Date.now() - 1000).toISOString();
      const sessionId = await confirm(owner, example, 1, shownAt);
      expect(
        await appCode(() =>
          discardLikeJobs(owner, { exampleId: example, count: 1, shownAt, sessionId, ip: IP }),
        ),
        job,
      ).toBe("NOT_FOUND");
      expect((await statusOf([example])).get(example)).toBe("failed");
    }
  });

  it("owner only: support and finance are refused by the service and by the definer", async () => {
    const example = await deadLetter({ error: `Error: ${newId()}` });
    for (const role of ["support", "finance", "moderator"] as const) {
      const who = await admin(role);
      expect(await appCode(() => previewDiscardLikeJobs(who, example)), role).toBe("FORBIDDEN");
    }
    // The database wall on its own: the repo call under support's scope (the service's check skipped).
    const support = await admin("support");
    await expect(
      transaction(support, (tx) => previewDiscardLike(support, tx, example)),
    ).rejects.toThrow();
    await expect(
      transaction(support, (tx) => discardLike(support, tx, example, new Date(), 1)),
    ).rejects.toThrow();
    expect((await statusOf([example])).get(example)).toBe("failed");
  });

  it("caps: the definer refuses more than 500 or a time in the future; the service refuses a future time", async () => {
    const owner = await admin("owner");
    const example = await deadLetter({ error: `Error: ${newId()}` });
    const future = new Date(Date.now() + 60 * MIN).toISOString();
    const sessionId = await confirm(owner, example, 1, future);
    expect(
      await appCode(() =>
        discardLikeJobs(owner, {
          exampleId: example,
          count: 1,
          shownAt: future,
          sessionId,
          ip: IP,
        }),
      ),
    ).toBe("VALIDATION");
    const past = new Date(Date.now() - 1000).toISOString();
    const big = await confirm(owner, example, 501, past);
    await expect(
      discardLikeJobs(owner, {
        exampleId: example,
        count: 501,
        shownAt: past,
        sessionId: big,
        ip: IP,
      }),
    ).rejects.toThrow();
    expect((await statusOf([example])).get(example)).toBe("failed");
  });
});
