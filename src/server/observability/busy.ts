import "server-only";
import * as Sentry from "@sentry/node";
import { requestLogger } from "@/server/log";
import { raiseAlert } from "@/server/ops/alerts";

/**
 * C-209 (P2-16, security design check 8 Dec; every transactional action since P5-11): an action answered busy (a
 * lock wait past its limit, or a statement past the 5 s web timeout; nothing was recorded). Expected under load, so
 * it is not an `error.unexpected`:
 *  - every answer is one `warn` line: action, shop id (if the caller acts for a shop), `sqlstate`, request id. The
 *    field is `sqlstate`, not
 *    `code` (a redacted log key), and the raw pg error is never passed on: it carries `query` and `parameters`
 *    (receipt JSON, user ids).
 *  - Sentry gets at most one warning per group and shop per 5 min, so load can't burn the free quota (the
 *    per-process cap in sentry.ts still applies on top). The group is the fingerprint: "decisions" for the shop's
 *    decisions (one queue), else the action's name, so one slow action is one Sentry issue and never hides another.
 *    Actions with no shop share one entry per action. The entries remembered for that are capped
 *    (MAX_TRACKED_SHOPS): when the map is still full after expired entries are swept, the warning is skipped
 *    (security review LOW 1, 8 Dec), so memory stays bounded; every answer is still logged.
 *  - ≥ 20 busy answers within 5 min, counted in total (from any shops; one shop's 20 count too: a queue that
 *    long is worth a look), raise the developers' `error.unexpected` alert (SECURITY §12 error-rate alert) once
 *    per window.
 * State is per process: with two web replicas a shop sends at most two warnings per window.
 */
export const BUSY_SENTRY_WINDOW_MS = 5 * 60_000;
export const BUSY_ALERT = { count: 20, windowMs: 5 * 60_000 } as const;
/** Most entries (group and shop) remembered for the Sentry window; past it (after a sweep of expired entries) the warning is skipped. */
export const MAX_TRACKED_SHOPS = 1_000;

export type BusyReport = {
  action: string;
  shopId?: string;
  sqlstate: string;
  requestId: string;
  /** Default: the action's name. */
  group?: string;
};

const sentAt = new Map<string, number>();
/** The latest busy answers' times (any shop), oldest first, at most BUSY_ALERT.count. */
const recent: number[] = [];
let alertedUntil = Number.NEGATIVE_INFINITY;

export function captureBusy(report: BusyReport, now = Date.now()): void {
  const { action, shopId, sqlstate, requestId, group = action } = report;
  const key = `${group}:${shopId ?? ""}`;
  requestLogger(requestId, { action }).warn(
    { ...(shopId ? { shopId } : {}), sqlstate },
    "action answered busy: a database lock wait or timeout (nothing recorded)",
  );

  const last = sentAt.get(key);
  if (last === undefined || now - last >= BUSY_SENTRY_WINDOW_MS) {
    if (last === undefined && sentAt.size >= MAX_TRACKED_SHOPS) {
      for (const [k, at] of sentAt) if (now - at >= BUSY_SENTRY_WINDOW_MS) sentAt.delete(k);
    }
    // An entry already remembered only refreshes its entry; a new one needs room (hard bound).
    const tracked = last !== undefined || sentAt.size < MAX_TRACKED_SHOPS;
    if (tracked) sentAt.set(key, now);
    if (tracked && Sentry.isInitialized()) {
      Sentry.withScope((scope) => {
        scope.setFingerprint(["db-busy", group]);
        scope.setTag("where", action);
        scope.setTag("sqlstate", sqlstate);
        if (shopId) scope.setTag("shop_id", shopId);
        scope.setTag("request_id", requestId);
        Sentry.captureMessage("An action answered busy (database lock wait or timeout)", "warning");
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
        where: "actions busy",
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
