import "server-only";
import { log } from "@/server/log";
import { raiseAlert } from "@/server/ops/alerts";

/**
 * Security and operational alerts (SECURITY §12: "account lockouts … all alerts go to both developers";
 * P0-18 outbox health). Each is a structured log line with an `alert` field, then goes to both developers by
 * email, deduplicated per kind (one email per 5 minutes with a count of the rest): src/server/ops/alerts.ts
 * (P0-13, C-22). Callers never pass personal data: hashed keys, ids and counts only.
 */
export type SecurityAlertEvent =
  | "auth.lockout"
  | "auth.admin_ip_denied"
  | "auth.password_reset_volume"
  | "auth.password_reset_stopped"
  | "auth.review_access_on"
  | "auth.review_failures"
  | "auth.review_stopped"
  | "audit.integrity";

/** `urgent` (P5-07: the audit chain's integrity) is sent past the daily ceilings (alerts.ts). */
export function securityAlert(
  event: SecurityAlertEvent,
  detail: Record<string, unknown>,
  opts: { urgent?: boolean } = {},
): void {
  log().warn({ alert: event, category: "security", ...detail }, `security alert: ${event}`);
  raiseAlert({
    kind: event,
    category: "security",
    detail,
    ...(opts.urgent ? { urgent: true } : {}),
  });
}

/**
 * Operational alerts (P0-18: outbox rows waiting > 2 min, dispatched jobs lost from redis-queue; P1-01: a public
 * code could not be generated; P1-10: a notice job could not read what it announces, a notifications partition
 * is missing ahead).
 */
export type OpsAlertEvent =
  | "outbox.stale"
  | "outbox.lost"
  | "codes.exhausted"
  | "notifications.undelivered"
  | "health.partitions"
  | "integrity.issue"
  | "dsar.failed"
  | "recovery.failed"
  | "erasure.refused"
  | "erasure.overdue"
  | "complaint.received"
  | "complaint.ack_due"
  | "push.refused"
  | "email.application_ceiling"
  | "email.password_link_delayed"
  | "broadcast.scheduled"
  | "audit.export_lag"
  | "audit.drop_refused";

export function opsAlert(event: OpsAlertEvent, detail: Record<string, unknown>): void {
  log().warn({ alert: event, category: "ops", ...detail }, `ops alert: ${event}`);
  raiseAlert({ kind: event, category: "ops", detail });
}
