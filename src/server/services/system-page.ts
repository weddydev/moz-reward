import "server-only";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import type { IntegrityCheck } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { type RouteStatsView, readRouteStats } from "@/server/ops/route-stats";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  discardLike,
  previewDiscardLike,
  type FailedJobAction,
  FAILED_JOBS_PAGE_SIZE,
  type FailedJobRow,
  readFailedJobsPage,
  requestFailedJob,
} from "@/server/repos/failed-jobs";
import { type OpenIssue, openIssuesForAdmin } from "@/server/repos/integrity";
import { audit } from "./audit";

/**
 * The admin System page's own data (P2-15 step D, plan §4; PRODUCT §2: admin owner only): the dead letters with
 * retry / discard, and the open data-integrity issues. The health snapshot stays the P0-13 read (`readOpsSnapshot`).
 */

export const SYSTEM_MESSAGES = {
  notFound: "This failed job is no longer listed. Reload the page.",
  erased: "This job's data was erased; discard it.",
  alreadyRetried: "This job was already retried.",
  alreadyDiscarded: "This job was already discarded.",
  countChanged: "The number of matching jobs has changed. Close this and look again.",
} as const;

function requireOwner(scope: AdminScope): void {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
}

/**
 * P5-14: the mail jobs that make a new link into a staff or admin account each time they run. Retrying one is sending
 * a link again, so it takes a step-up. A new job of this kind goes here.
 */
const ACCOUNT_LINK_JOBS: ReadonlySet<string> = new Set([
  "shop-activated",
  "staff-invite",
  "admin-invite",
  "staff-second-factor-link",
  "password-reset-link",
  "password-reset-admin-link",
]);

export type SystemPageData = {
  failedJobs: FailedJobRow[];
  /** The cursor of the next (older) page, or null on the last page. */
  olderCursor: string | null;
  integrity: { counts: Partial<Record<IntegrityCheck, number>>; oldest: OpenIssue[] };
};

/** `<failedAt ISO>_<id>`; anything else is the first page (a tampered cursor never errors). */
export function decodeFailedJobsCursor(raw: string | undefined): { at: Date; id: string } | null {
  if (!raw || raw.length > 80) return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)_([0-9a-f-]{36})$/.exec(raw);
  if (!m?.[1] || !m[2]) return null;
  const at = new Date(m[1]);
  return Number.isNaN(at.getTime()) ? null : { at, id: m[2] };
}

export const encodeFailedJobsCursor = (row: { failedAt: Date; id: string }): string =>
  `${row.failedAt.toISOString()}_${row.id}`;

/** The System page's failed jobs (50 a page, newest first) and integrity card, in one `admin.read`. */
// admin-scope: the platform's own operations data (no shop data), owner only; audited by adminRead
export async function readSystemPage(
  scope: AdminScope,
  cursor: string | undefined,
): Promise<SystemPageData> {
  requireOwner(scope);
  const before = decodeFailedJobsCursor(cursor);
  return adminRead(scope, { entity: "system", reason: "system" }, async (tx) => {
    const failedJobs = await readFailedJobsPage(scope, tx, before);
    const integrity = await openIssuesForAdmin(scope, tx);
    // "Older" only when there is an older row (P2-16): a full page can be the last one. The definer caps a page
    // at its size, so one more row is asked for past the last one rather than size + 1.
    const last = failedJobs.at(-1);
    const older =
      last && failedJobs.length >= FAILED_JOBS_PAGE_SIZE
        ? (await readFailedJobsPage(scope, tx, { at: last.failedAt, id: last.id }, 1)).length > 0
        : false;
    return {
      failedJobs,
      olderCursor: last && older ? encodeFailedJobsCursor(last) : null,
      integrity,
    };
  });
}

/**
 * P5-12 (C-305): the per-route request figures of the last hour, owner only like the rest of the page. They are
 * platform metrics from redis-queue (route patterns, counts, latency bands: no personal data), so there is no
 * `admin.read` audit row for them. Redis down → null, and the card says so; the page still renders.
 */
// admin-scope: platform request metrics (no shop or personal data), owner only
export async function readSystemRouteStats(scope: AdminScope): Promise<RouteStatsView | null> {
  requireOwner(scope);
  try {
    return await readRouteStats();
  } catch (err) {
    log().warn({ err }, "route stats unavailable");
    return null;
  }
}

/**
 * An admin owner's retry or discard of one dead letter: the definer moves the row (retry only from `failed`, never an
 * erased payload; discard only from `failed`), and in the same transaction its audit row and the worker's outbox row
 * (`scheduled:failed-job-action`, carrying the new retry count, so a replay is a no-op). Retrying a job that makes a
 * new account link uses up a step-up bound to this failed job (P5-14), last, so a refusal rolls the rest back and a
 * job that can't be retried never costs a code.
 */
// admin-scope: an audited retry / discard of one platform dead letter, owner only (definer)
export async function requestFailedJobAction(
  scope: AdminScope,
  input: {
    failedJobId: string;
    action: FailedJobAction;
    ip: string;
    sessionId?: string | undefined;
  },
): Promise<{ status: "retrying" | "discarded" }> {
  requireOwner(scope);
  return transaction(scope, async (tx) => {
    const res = await requestFailedJob(scope, tx, input.failedJobId, input.action);
    if (res.outcome === "not_found") throw new AppError("NOT_FOUND", SYSTEM_MESSAGES.notFound);
    if (res.outcome !== "ok") {
      const message =
        res.outcome === "erased"
          ? SYSTEM_MESSAGES.erased
          : res.status === "discarded"
            ? SYSTEM_MESSAGES.alreadyDiscarded
            : SYSTEM_MESSAGES.alreadyRetried;
      throw new AppError("CONFLICT", message);
    }
    await writeOutbox(scope, tx, "scheduled", "failed-job-action", {
      failedJobId: input.failedJobId,
      action: input.action,
      retryCount: res.retryCount,
    });
    await audit(tx, {
      actor: scope,
      action: input.action === "retry" ? "job.retry" : "job.discard",
      entity: "failed_job",
      entityId: input.failedJobId,
      meta: { queue: res.queue, job: res.jobName, retryCount: res.retryCount },
      ip: input.ip,
    });
    if (input.action === "retry" && res.queue === "email" && ACCOUNT_LINK_JOBS.has(res.jobName)) {
      if (!input.sessionId) throw new AppError("REAUTH_REQUIRED");
      const granted = await consumeStepUp({
        sessionId: input.sessionId,
        userId: scope.userId,
        retryJobId: input.failedJobId,
        purpose: "jobs-retry",
      });
      if (!granted) throw new AppError("MFA_REQUIRED");
    }
    return { status: input.action === "retry" ? "retrying" : "discarded" };
  });
}

/**
 * fix-qa-1212 M7 "Discard all like this" (admin owner): the file-job dead letters with the example's queue, job and
 * exact error. The preview answers how many a discard would take and when that count was made; the owner's step-up
 * is bound to (example, count, that time) (S7), and the discard takes at most that many, only rows that had failed by
 * then. One audit row for the batch (queue, job, count, error hash, example) in the same transaction as the definer
 * and one replay-safe worker row per discarded job (as a single discard). File jobs only: never erasure, DSAR or
 * recovery jobs (the definer's allowlist).
 */
export type DiscardLikeView = { job: string; count: number; shownAt: string };

export function discardLikeTarget(exampleId: string, count: number, shownAt: string): string {
  // Security review L3: the step-up stores and the discard looks up the same moment in one form.
  const at = new Date(shownAt);
  const time = Number.isNaN(at.getTime()) ? shownAt : at.toISOString();
  return `${exampleId}:${String(count)}:${time}`;
}

// admin-scope: the platform's own operations data (no shop data), owner only (definer)
export async function previewDiscardLikeJobs(
  scope: AdminScope,
  exampleId: string,
): Promise<DiscardLikeView> {
  requireOwner(scope);
  const preview = await transaction(scope, (tx) => previewDiscardLike(scope, tx, exampleId));
  if (!preview) throw new AppError("NOT_FOUND", SYSTEM_MESSAGES.notFound);
  return {
    job: `${preview.queue}:${preview.jobName}`,
    count: preview.matching,
    shownAt: preview.shownAt.toISOString(),
  };
}

/**
 * P4-10 (fix-qa-1212-1 security L6): the step-up binds its grant to the count the client sends, so it re-runs the
 * preview first and refuses a count above what matches now (the definer still caps at 500 and at the confirmed count).
 */
export async function checkDiscardLikeCount(
  scope: AdminScope,
  exampleId: string,
  count: number,
): Promise<void> {
  const preview = await previewDiscardLikeJobs(scope, exampleId);
  if (count > preview.count) throw new AppError("CONFLICT", SYSTEM_MESSAGES.countChanged);
}

// admin-scope: an audited bulk discard of platform dead letters, owner only (definer), bound to the step-up
export async function discardLikeJobs(
  scope: AdminScope,
  input: { exampleId: string; count: number; shownAt: string; sessionId: string; ip: string },
): Promise<{ discarded: number }> {
  requireOwner(scope);
  const shownAt = new Date(input.shownAt);
  if (Number.isNaN(shownAt.getTime()) || shownAt.getTime() > Date.now()) {
    throw new AppError("VALIDATION");
  }
  const granted = await consumeStepUp({
    sessionId: input.sessionId,
    userId: scope.userId,
    discardTarget: discardLikeTarget(input.exampleId, input.count, shownAt.toISOString()),
    purpose: "jobs-discard",
  });
  if (!granted) throw new AppError("MFA_REQUIRED");
  return transaction(scope, async (tx) => {
    const preview = await previewDiscardLike(scope, tx, input.exampleId);
    if (!preview) throw new AppError("NOT_FOUND", SYSTEM_MESSAGES.notFound);
    const rows = await discardLike(scope, tx, input.exampleId, shownAt, input.count);
    for (const row of rows) {
      await writeOutbox(scope, tx, "scheduled", "failed-job-action", {
        failedJobId: row.id,
        action: "discard",
        retryCount: row.retryCount,
      });
    }
    await audit(tx, {
      actor: scope,
      action: "job.discard_like",
      entity: "failed_job",
      entityId: input.exampleId,
      meta: {
        queue: preview.queue,
        job: preview.jobName,
        count: rows.length,
        shown: input.count,
        errorHash: preview.errorHash,
      },
      ip: input.ip,
    });
    return { discarded: rows.length };
  });
}
