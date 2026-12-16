import "server-only";
import {
  auditChainPrefix,
  buildAuditObject,
  EXPORT_LAG_ALERT_HOURS,
  exportableEnd,
  exportLagHours,
  floorHour,
  GENESIS_HASH,
  HOUR_MS,
  parseAuditManifest,
  sha256Hex,
} from "@/lib/audit-chain";
import { newId } from "@/lib/id";
import type { SystemScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import {
  type AuditBucket,
  auditBucket,
  auditBucketConfigured,
} from "@/server/integrations/storage/audit-bucket";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import {
  allBatches,
  auditPartitionRanges,
  auditRowsBefore,
  auditRowsBetween,
  auditRowsForVerify,
  exportClock,
  inExportTransaction,
  insertBatch,
  latestBatch,
  oldestAuditAt,
} from "@/server/repos/audit-export";
import { opsAlert, securityAlert } from "@/server/security/alert";

/**
 * P5-07 step C (SECURITY §12, §15; plan docs/plans/p5-07.md rows 8–9; design check HIGH-1, HIGH-2, MED-6, MED-7):
 * the audit log goes hourly to write-once storage as a hash chain, and a daily job proves the database still matches
 * what was written.
 *
 * Export (`scheduled:audit-export`, hourly at :12): one transaction per UTC hour, holding the export lock (a second
 * export skips). The next hour after the watermark goes out only once it ends at or before the bound: `now − 5 min`
 * and the start of the oldest open transaction (whose rows, stamped with that start, may still commit). Its object
 * (rows + manifest, src/lib/audit-chain.ts) is deterministic, written with `If-None-Match: *`: on "exists" the stored
 * bytes are compared, equal → the batch is recorded (a retry after a crash), different → critical alert, stop.
 *
 * Verify (`scheduled:audit-verify`, daily; `pnpm audit:verify`): the chain is walked through the manifests read from
 * the locked bucket (contiguous, each continuing the last), and each hour still in the database is rebuilt from its
 * rows and compared byte for byte with the stored object. The batch rows are cross-checked but never the proof.
 */

/** Hours exported per run at most (a backlog after a pause catches up over a few runs). */
export const EXPORT_MAX_HOURS = 500;
/** Problems named in one alert (the rest are counted). */
const ALERT_SAMPLE = 5;

export type ExportOptions = {
  /** Tests: the clock the bound uses instead of the database's (open transactions still bound it). */
  asOf?: Date;
  maxHours?: number;
  bucket?: AuditBucket;
};

export type ExportResult = {
  /** Hours exported (objects written or found equal and recorded). */
  hours: number;
  rows: number;
  /** Another export held the lock. */
  skipped: boolean;
  /** The bucket isn't configured in this environment (staging before H-103). */
  notConfigured: boolean;
  /** The watermark after the run (null before the first export). */
  watermark: Date | null;
  lagHours: number;
};

/** One hour, or a reason to stop: "skipped" (lock held) or "caught-up" (the next hour isn't over yet). */
async function exportOneHour(
  scope: SystemScope,
  bucket: AuditBucket,
  asOf: Date | undefined,
): Promise<{ rows: number } | "skipped" | "caught-up"> {
  const out = await inExportTransaction(scope, async (q) => {
    const clock = await exportClock(q);
    const end = exportableEnd({ now: asOf ?? clock.now, oldestOpenXact: clock.oldestOpenXact });
    const last = await latestBatch(q);
    let from: Date;
    if (last) from = last.toAt;
    else {
      const oldest = await oldestAuditAt(q);
      // The chain starts at the oldest row's hour; with no row yet there is nothing to anchor.
      if (!oldest) return "caught-up" as const;
      from = floorHour(oldest);
    }
    const to = new Date(from.getTime() + HOUR_MS);
    if (to.getTime() > end.getTime()) return "caught-up" as const;

    const chain = last?.chainId ?? newId();
    const seq = (last?.seq ?? 0) + 1;
    const prev = last?.lastHash ?? GENESIS_HASH;
    const rows = await auditRowsBetween(q, from, to);
    const object = buildAuditObject({ chain, seq, from, prev, rows });

    if ((await bucket.putIfAbsent(object.key, object.body)) === "exists") {
      const stored = await bucket.get(object.key);
      if (!stored || sha256Hex(stored) !== object.sha256) {
        securityAlert(
          "audit.integrity",
          { check: "export_object_differs", key: object.key, seq },
          { urgent: true },
        );
        throw new Error(`audit export: ${object.key} exists with other content`);
      }
      log().info({ key: object.key, seq }, "audit export: object already written, recorded");
    }
    await insertBatch(q, {
      seq,
      chainId: chain,
      fromAt: from,
      toAt: to,
      rowCount: rows.length,
      prevHash: prev,
      lastHash: object.manifest.last,
      objectKey: object.key,
      objectSha256: object.sha256,
    });
    return { rows: rows.length };
  });
  return out ?? "skipped";
}

export async function runAuditExport(
  scope: SystemScope,
  opts: ExportOptions = {},
): Promise<ExportResult> {
  const result: ExportResult = {
    hours: 0,
    rows: 0,
    skipped: false,
    notConfigured: false,
    watermark: null,
    lagHours: 0,
  };
  if (!opts.bucket && !auditBucketConfigured()) {
    result.notConfigured = true;
    if (env().APP_ENV === "production")
      opsAlert("audit.export_lag", { reason: "bucket_not_configured" });
    else log().warn("audit export: no audit bucket in this environment (H-103); nothing exported");
    return result;
  }
  const bucket = opts.bucket ?? auditBucket;
  const max = opts.maxHours ?? EXPORT_MAX_HOURS;
  try {
    while (result.hours < max) {
      const one = await exportOneHour(scope, bucket, opts.asOf);
      if (one === "skipped") {
        result.skipped = result.hours === 0;
        break;
      }
      if (one === "caught-up") break;
      result.hours += 1;
      result.rows += one.rows;
    }
  } finally {
    // Also after a failed hour (bucket down, an object that differs): the lag alert follows the watermark.
    await checkLag(scope, opts.asOf, result);
  }
  return result;
}

/** MED-6: the watermark (or, before the first export, the oldest row) more than 3 hours behind → alert. */
async function checkLag(
  scope: SystemScope,
  asOf: Date | undefined,
  result: ExportResult,
): Promise<void> {
  const state = await exportState(scope);
  result.watermark = state.watermark;
  const behindFrom = state.watermark ?? state.oldestRow;
  if (!behindFrom) return;
  const now = asOf ?? state.now;
  result.lagHours = exportLagHours(now, behindFrom);
  if (result.lagHours > EXPORT_LAG_ALERT_HOURS)
    opsAlert("audit.export_lag", { hoursBehind: result.lagHours });
}

async function exportState(
  scope: SystemScope,
): Promise<{ watermark: Date | null; oldestRow: Date | null; now: Date }> {
  return withScope(scope, async (q) => {
    const last = await latestBatch(q);
    const clock = await exportClock(q);
    return {
      watermark: last?.toAt ?? null,
      oldestRow: last ? null : await oldestAuditAt(q),
      now: clock.now,
    };
  });
}

// ------------------------------------------------------------------------------------------------- verify

export type VerifyProblem = {
  check:
    | "object_unreadable"
    | "chain_broken"
    | "content_mismatch"
    | "partition_missing"
    | "batch_row_mismatch"
    | "object_missing"
    | "unrecorded_objects"
    | "rows_before_chain"
    | "no_batches";
  key?: string;
  seq?: number;
};

export type VerifyResult = {
  ok: boolean;
  /** Objects whose hour was rebuilt from the database and compared. */
  checked: number;
  /** Objects whose month was dropped by retention (chain checked through their manifests only). */
  retired: number;
  objects: number;
  problems: VerifyProblem[];
};

const RETENTION_MONTHS = 24;

/** The first instant of the oldest month the retention drop may have removed rows from (definer, drizzle/0141). */
function retentionFloor(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - RETENTION_MONTHS, 1));
}

export async function verifyAuditExport(
  scope: SystemScope,
  opts: { bucket?: AuditBucket; now?: Date } = {},
): Promise<VerifyResult> {
  const bucket = opts.bucket ?? auditBucket;
  const now = opts.now ?? new Date();
  const problems: VerifyProblem[] = [];
  const result: VerifyResult = { ok: true, checked: 0, retired: 0, objects: 0, problems };

  const batches = await allBatches(scope);
  const first = batches[0];
  if (!first) {
    // Nothing exported yet: fine only while the database has nothing to export either.
    if (
      (await auditRowsBefore(
        scope,
        new Date(now.getTime() - (EXPORT_LAG_ALERT_HOURS + 1) * HOUR_MS),
      )) > 0
    )
      problems.push({ check: "no_batches" });
    return finish(result);
  }
  const keys = await bucket.listAll(auditChainPrefix(first.chainId));
  result.objects = keys.length;
  const partitions = await auditPartitionRanges(scope);
  const floor = retentionFloor(now);
  const covered = (from: Date, to: Date): boolean =>
    partitions.some(
      (p) => p.lower.getTime() <= from.getTime() && p.upper.getTime() >= to.getTime(),
    );

  let prevTo: string | null = null;
  let prevLast = GENESIS_HASH;
  let seq = 0;
  for (const key of keys) {
    seq += 1;
    const body = await bucket.get(key);
    const manifest = body ? parseAuditManifest(body) : null;
    if (!body || !manifest) {
      problems.push({ check: "object_unreadable", key, seq });
      break;
    }
    if (
      manifest.chain !== first.chainId ||
      manifest.seq !== seq ||
      manifest.prev !== prevLast ||
      (prevTo !== null && manifest.from !== prevTo)
    ) {
      problems.push({ check: "chain_broken", key, seq });
      break;
    }
    const from = new Date(manifest.from);
    const to = new Date(manifest.to);
    if (!covered(from, to)) {
      // No partition holds this hour: an empty hour is fine; one with rows only if retention dropped its month.
      if (manifest.count > 0) {
        if (to.getTime() <= floor.getTime()) result.retired += 1;
        else problems.push({ check: "partition_missing", key, seq });
      }
    } else {
      const rows = await auditRowsForVerify(scope, from, to);
      const rebuilt = buildAuditObject({
        chain: first.chainId,
        seq,
        from,
        prev: manifest.prev,
        rows,
      });
      if (rebuilt.sha256 !== sha256Hex(body))
        problems.push({ check: "content_mismatch", key, seq });
      result.checked += 1;
    }
    // The batch row should agree (a tampered batch row is reported, but the bucket is what the chain follows).
    const b = batches[seq - 1];
    if (
      b &&
      (b.objectKey !== key || b.objectSha256 !== sha256Hex(body) || b.lastHash !== manifest.last)
    )
      problems.push({ check: "batch_row_mismatch", key, seq });
    prevTo = manifest.to;
    prevLast = manifest.last;
  }

  // Every recorded batch has its object; at most one object past the newest batch (an export that wrote its object
  // and stopped before recording it: the next run finds it equal and records it).
  if (problems.length === 0) {
    if (batches.length > keys.length)
      problems.push({
        check: "object_missing",
        seq: keys.length + 1,
        key: batches[keys.length]?.objectKey ?? "",
      });
    else if (keys.length - batches.length > 1) problems.push({ check: "unrecorded_objects" });
  }
  // Rows older than the chain's first hour sit outside every object (a back-dated insert).
  if ((await auditRowsBefore(scope, first.fromAt)) > 0)
    problems.push({ check: "rows_before_chain" });
  return finish(result);
}

function finish(result: VerifyResult): VerifyResult {
  result.ok = result.problems.length === 0;
  if (!result.ok) {
    securityAlert(
      "audit.integrity",
      {
        check: "verify",
        problems: result.problems.length,
        sample: result.problems
          .slice(0, ALERT_SAMPLE)
          .map((p) => `${p.check}${p.key ? ` ${p.key}` : ""}`),
      },
      { urgent: true },
    );
  }
  return result;
}
