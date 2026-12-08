import "server-only";
import * as Sentry from "@sentry/node";
import { requestLogger } from "@/server/log";
import { raiseAlert } from "@/server/ops/alerts";

/**
 * C-209 (P2-16, security design check 8 Dec): a decision answered busy (its shop's receipt counter stayed locked
 * past 3 s, or a statement passed the 5 s web timeout; nothing was recorded). Expected under load, so it is not
 * an `error.unexpected`:
 *  - every answer is one `warn` line: action, shop id, `sqlstate`, request id. The field is `sqlstate`, not
 *    `code` (a redacted log key), and the raw pg error is never passed on: it carries `query` and `parameters`
 *    (receipt JSON, user ids).
 *  - Sentry gets at most one warning per shop per 5 min, all under one fingerprint, so load can't burn the free
 *    quota (the per-process cap in sentry.ts still applies on top). The shops remembered for that are capped
 *    (MAX_TRACKED_SHOPS): when the map is still full after expired entries are swept, the warning is skipped
 *    (security review LOW 1, 8 Dec), so memory stays bounded; every answer is still logged.
 *  - ≥ 20 busy answers within 5 min, counted in total (from any shops; one shop's 20 count too: a queue that
 *    long is worth a look), raise the developers' `error.unexpected` alert (SECURITY §12 error-rate alert) once
 *    per window.
 * State is per process: with two web replicas a shop sends at most two warnings per window.
 */
export const BUSY_SENTRY_WINDOW_MS = 5 * 60_000;
export const BUSY_ALERT = { count: 20, windowMs: 5 * 60_000 } as const;
/** Most shops remembered for the Sentry window; past it (after a sweep of expired entries) the warning is skipped. */
export const MAX_TRACKED_SHOPS = 1_000;

export type BusyReport = { action: string; shopId: string; sqlstate: string; requestId: string };

const sentAt = new Map<string, number>();
/** The latest busy answers' times (any shop), oldest first, at most BUSY_ALERT.count. */
const recent: number[] = [];
let alertedUntil = Number.NEGATIVE_INFINITY;

export function captureBusy(report: BusyReport, now = Date.now()): void {
  const { action, shopId, sqlstate, requestId } = report;
  requestLogger(requestId, { action }).warn(
    { shopId, sqlstate },
    "decision answered busy: the shop's approvals are queued (nothing recorded)",
  );

  const last = sentAt.get(shopId);
  if (last === undefined || now - last >= BUSY_SENTRY_WINDOW_MS) {
    if (last === undefined && sentAt.size >= MAX_TRACKED_SHOPS) {
      for (const [id, at] of sentAt) if (now - at >= BUSY_SENTRY_WINDOW_MS) sentAt.delete(id);
    }
    // A shop already remembered only refreshes its entry; a new one needs room (hard bound).
    const tracked = last !== undefined || sentAt.size < MAX_TRACKED_SHOPS;
    if (tracked) sentAt.set(shopId, now);
    if (tracked && Sentry.isInitialized()) {
      Sentry.withScope((scope) => {
        scope.setFingerprint(["db-busy", "decisions"]);
        scope.setTag("where", action);
        scope.setTag("sqlstate", sqlstate);
        scope.setTag("shop_id", shopId);
        scope.setTag("request_id", requestId);
        Sentry.captureMessage(
          "A shop decision answered busy (database lock wait or timeout)",
          "warning",
        );
      });
    }
  }

  recent.push(now);
  if (recent.length > BUSY_ALERT.count) recent.shift();
  const first = recent[0];
  if (
    recent.length >= BUSY_ALERT.count &&
    first !== undefined &&
    now - first < BUSY_ALERT.windowMs &&
    now >= alertedUntil
  ) {
    alertedUntil = now + BUSY_ALERT.windowMs;
    raiseAlert({
      kind: "error.unexpected",
      category: "ops",
      detail: {
        where: "decisions busy",
        busy: BUSY_ALERT.count,
        windowMin: BUSY_ALERT.windowMs / 60_000,
      },
    });
  }
}

/** Tests only: forget every window. */
export function resetBusyReports(): void {
  sentAt.clear();
  recent.length = 0;
  alertedUntil = Number.NEGATIVE_INFINITY;
}
