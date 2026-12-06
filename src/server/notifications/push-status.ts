import "server-only";

/**
 * What a push service's answer means for one delivery (P3-07, security design MUST 4). Pure, so every status has
 * its unit case.
 *
 * - 2xx: sent.
 * - 404/410: the subscription is gone; only these delete it.
 * - 429: try again after `Retry-After` (seconds or an HTTP date), capped at an hour; a missing or bad header backs off.
 * - 5xx, a timeout or a network error: back off (30 s, 1, 2, 4 min …); at most 5 attempts in all.
 * - Anything else (400 bad request, 403 = VAPID mismatch, 413 too large, a 30x redirect, which is never followed):
 *   no retry and no delete, and the operators are alerted. A 403 means our key is wrong, not the device: deleting
 *   on it would wipe every subscription.
 */
export type PushSendOutcome =
  | { kind: "ok"; status: number }
  | { kind: "status"; status: number; retryAfter: string | null }
  | { kind: "network" };

export type PushAction =
  | { action: "sent" }
  | { action: "gone" }
  | { action: "retry"; at: Date }
  | { action: "failed"; alert: boolean; reason: string };

export const MAX_PUSH_ATTEMPTS = 5;
export const RETRY_AFTER_CAP_MS = 60 * 60_000;
const BACKOFF_BASE_MS = 30_000;

/** `Retry-After` in ms from `now` (delta-seconds or an HTTP date), or null when absent or unreadable. */
export function retryAfterMs(header: string | null, now: Date): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // An HTTP date starts with the day's name ("Mon, 07 Dec 2026 12:05:00 GMT"); anything else isn't one.
  if (!/^[A-Za-z]{3}, /.test(value)) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}

/** The wait before attempt `attempts + 1` (attempts already made ≥ 1). */
export const backoffMs = (attempts: number): number =>
  Math.min(RETRY_AFTER_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));

/** `attempts` counts this one (1 for the first try). */
export function classifyPushOutcome(
  outcome: PushSendOutcome,
  attempts: number,
  now: Date,
): PushAction {
  if (outcome.kind === "ok") return { action: "sent" };
  const retry = (waitMs: number): PushAction =>
    attempts >= MAX_PUSH_ATTEMPTS
      ? { action: "failed", alert: false, reason: "attempts exhausted" }
      : { action: "retry", at: new Date(now.getTime() + Math.min(RETRY_AFTER_CAP_MS, waitMs)) };
  if (outcome.kind === "network") return retry(backoffMs(attempts));
  const { status } = outcome;
  if (status >= 200 && status < 300) return { action: "sent" };
  if (status === 404 || status === 410) return { action: "gone" };
  if (status === 429) return retry(retryAfterMs(outcome.retryAfter, now) ?? backoffMs(attempts));
  if (status >= 500 && status < 600) return retry(backoffMs(attempts));
  return { action: "failed", alert: true, reason: `status ${String(status)}` };
}
