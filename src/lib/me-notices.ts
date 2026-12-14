import { DSAR_FILE_DAYS } from "@/lib/dsar";

/**
 * Which P2-13 notices Me shows (plan §4 [8], §5 [10]); pure, so the service only reads the customer's own rows.
 *   - Recovery: an approved move of the login email whose 72-hour hold hasn't ended (Cancel stops it).
 *   - Export: the newest ready copy of their data still downloadable: its file kept (not swept), within the 7 days
 *     after it was ready, and under the 5 downloads the definer allows (`dsar_take_download`, 0072).
 */

/** The most downloads one export allows (data_requests_downloads, 0072). */
export const DSAR_MAX_DOWNLOADS = 5;
const DAY_MS = 86_400_000;

export type RecoveryRow = {
  id: string;
  status: string;
  holdUntil: Date | null;
  newEmailMasked: string;
};
export type RecoveryNotice = { recoveryId: string; changesAt: Date; newEmailMasked: string };

export function pendingRecoveryNotice(
  rows: readonly RecoveryRow[],
  now: Date,
): RecoveryNotice | null {
  const live = rows
    .filter((r) => r.status === "approved" && r.holdUntil && r.holdUntil.getTime() > now.getTime())
    .sort((a, b) => (b.holdUntil?.getTime() ?? 0) - (a.holdUntil?.getTime() ?? 0))[0];
  if (!live?.holdUntil) return null;
  return { recoveryId: live.id, changesAt: live.holdUntil, newEmailMasked: live.newEmailMasked };
}

export type ExportRow = {
  id: string;
  kind: string;
  status: string;
  requestedAt: Date;
  finishedAt: Date | null;
  sweptAt: Date | null;
  downloadCount: number;
};
export type ExportNotice = { requestId: string; availableUntil: Date; downloadsLeft: number };

export function readyExportNotice(rows: readonly ExportRow[], now: Date): ExportNotice | null {
  let best: ExportNotice | null = null;
  for (const r of rows) {
    if (r.kind !== "export" || r.status !== "ready" || r.sweptAt || !r.finishedAt) continue;
    const availableUntil = new Date(r.finishedAt.getTime() + DSAR_FILE_DAYS * DAY_MS);
    const downloadsLeft = DSAR_MAX_DOWNLOADS - r.downloadCount;
    if (availableUntil.getTime() <= now.getTime() || downloadsLeft <= 0) continue;
    if (!best || availableUntil.getTime() > best.availableUntil.getTime())
      best = { requestId: r.id, availableUntil, downloadsLeft };
  }
  return best;
}

/** P5-01 (plan §3): a copy still being made ("We're preparing it"), so Me offers no second one. */
export type PendingExportNotice = { requestId: string; requestedAt: Date };

export function pendingExportNotice(rows: readonly ExportRow[]): PendingExportNotice | null {
  const row = rows.find((r) => r.kind === "export" && r.status === "pending");
  return row ? { requestId: row.id, requestedAt: row.requestedAt } : null;
}
