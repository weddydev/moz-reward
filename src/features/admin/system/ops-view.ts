import type { BadgeTone } from "@/components/ui/Badge";
import { formatDateTime } from "@/lib/format-date";
import type { IntegrityCheck } from "@/server/db/schema/integrity";
import type { FailedJobStatus } from "@/server/db/schema/jobs";
import { type HealthSnapshot, THRESHOLDS } from "@/server/ops/health-rules";
import { agoText } from "./view-model";

/**
 * The System page's P2-15 sections (plan §4, step D), pure so the wording and thresholds are unit-tested: the worker
 * row (red after 180 s, the same `schedulerStaleSec` as `/api/health/worker`), the failed-jobs rows and the
 * integrity card.
 */

const ageSec = (iso: string | null, now: Date): number | null =>
  iso === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 1000));

export type WorkerView = { stale: boolean; text: string };

/**
 * The worker was last seen at the newer of its health snapshot and its scheduler heartbeat. Older than 180 s → red,
 * "Worker last seen 7 Dec 2026, 14:03 (12 min ago)"; no snapshot at all → red, the worker has never reported.
 */
export function workerView(s: HealthSnapshot | null, now: Date): WorkerView {
  if (!s) return { stale: true, text: "Worker has not reported yet: check that it is running." };
  const seen = [s.takenAt, s.scheduler.lastRunAt]
    .filter((v): v is string => v !== null)
    .map((v) => Date.parse(v))
    .reduce((a, b) => Math.max(a, b));
  const seenIso = new Date(seen).toISOString();
  const age = ageSec(seenIso, now) ?? 0;
  const stale = age > THRESHOLDS.schedulerStaleSec;
  return {
    stale,
    text: stale
      ? `Worker last seen ${formatDateTime(new Date(seen))} (${agoText(age)})`
      : `Worker running · last seen ${agoText(age)}`,
  };
}

export const FAILED_JOB_STATUS: Record<FailedJobStatus, { label: string; tone: BadgeTone }> = {
  failed: { label: "Failed", tone: "danger" },
  retrying: { label: "Retrying", tone: "business" },
  succeeded: { label: "Succeeded", tone: "open" },
  discarded: { label: "Discarded", tone: "neutral" },
};

export type FailedJobView = {
  id: string;
  job: string;
  failedAt: string;
  attempts: number;
  retries: number;
  status: FailedJobStatus;
  statusLabel: string;
  tone: BadgeTone;
  error: string;
  note: string | null;
  canRetry: boolean;
  canDiscard: boolean;
  /** fix-qa-1212 M7: a failed file job offers "Discard all like this" (the definer's allowlist, mirrored). */
  canDiscardLike: boolean;
};

/** The file jobs a bulk discard may take (never erasure, DSAR or recovery jobs): `failed_job_is_file_job`, 0133. */
export const FILE_JOB_NAMES: readonly string[] = [
  "pdf:kit",
  "pdf:tag-batch",
  "pdf:invoice",
  "pdf:credit-note",
  "pdf:invoice-intl",
  "pdf:credit-note-intl",
  "pdf:receipt",
  "images:offer-banner",
  "exports:customer-list",
];

export function failedJobView(r: {
  id: string;
  queue: string;
  jobName: string;
  attempts: number;
  retryCount: number;
  failedAt: Date;
  status: FailedJobStatus;
  error: string;
  erased: boolean;
  resolutionNote: string | null;
}): FailedJobView {
  const s = FAILED_JOB_STATUS[r.status];
  return {
    id: r.id,
    job: `${r.queue}:${r.jobName}`,
    failedAt: formatDateTime(r.failedAt),
    attempts: r.attempts,
    retries: r.retryCount,
    status: r.status,
    statusLabel: s.label,
    tone: s.tone,
    error: r.error,
    note: r.erased && r.status === "failed" ? "Data erased: discard only" : r.resolutionNote,
    canRetry: r.status === "failed" && !r.erased,
    canDiscard: r.status === "failed",
    canDiscardLike: r.status === "failed" && FILE_JOB_NAMES.includes(`${r.queue}:${r.jobName}`),
  };
}

export const INTEGRITY_LABELS: Record<IntegrityCheck, string> = {
  membership_counters: "Membership counters",
  receipt_numbers: "Receipt numbers",
  reward_redeemed_twice: "Reward redeemed twice",
  redeem_not_zero: "Redemption not zero",
  request_approved_twice: "Request approved twice",
  approved_without_ledger: "Approved without ledger",
  approved_without_receipt: "Approved without receipt",
};

export type IntegrityView = {
  total: number;
  counts: { check: IntegrityCheck; label: string; n: number }[];
  oldest: { key: string; label: string; entity: string; detectedAt: string }[];
  lastRun: string;
};

export function integrityView(
  data: {
    counts: Partial<Record<IntegrityCheck, number>>;
    oldest: { check: IntegrityCheck; entity: string; entityId: string; detectedAt: Date }[];
  },
  lastRunAt: string | null,
  now: Date,
): IntegrityView {
  const counts = (Object.keys(INTEGRITY_LABELS) as IntegrityCheck[])
    .map((check) => ({ check, label: INTEGRITY_LABELS[check], n: data.counts[check] ?? 0 }))
    .filter((c) => c.n > 0);
  const age = ageSec(lastRunAt, now);
  return {
    total: counts.reduce((sum, c) => sum + c.n, 0),
    counts,
    oldest: data.oldest.map((o) => ({
      key: `${o.check}:${o.entity}:${o.entityId}`,
      label: INTEGRITY_LABELS[o.check],
      entity: `${o.entity} ${o.entityId}`,
      detectedAt: formatDateTime(o.detectedAt),
    })),
    lastRun:
      lastRunAt === null
        ? "No run recorded yet"
        : `${formatDateTime(new Date(lastRunAt))} (${agoText(age)})`,
  };
}
