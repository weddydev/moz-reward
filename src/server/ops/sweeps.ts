import "server-only";
import { PURGE_RULE_KEYS } from "@/lib/retention";
/**
 * Scheduled sweeps and their runtime alarms (ARCHITECTURE §4, §6: "each scheduled job has a runtime alarm: an
 * alert fires if a run exceeds its expected duration or does not run on schedule"). Each successful run records
 * its heartbeat (`sweep:<name>`) with the run's duration in ms; the health monitor raises `health.sweep` when a
 * sweep is late (no run within `everySec + graceSec`) or slow (last run over `maxRunSec`). Pure data, shared by
 * the job handlers and the health rules.
 */
export type SweepDef = {
  /** How often the schedule fires (scheduler.ts). */
  everySec: number;
  /** Lateness tolerated beyond the interval (start-up, queue lag, a slow previous run). */
  graceSec: number;
  /** A run longer than this is a warning sign (growth, lock waits) even when it finished. */
  maxRunSec: number;
  /**
   * The audit row of a run that changed rows (SECURITY §3; security review M2, P1-C close): the table it
   * changes, and the counters in its result that count changed rows. Empty runs write none (DECISIONS P0-20).
   * `adds`: the counters of work done, which add up over the attempts of one run; any other is a state each attempt
   * sees again, so the last one stands.
   */
  audit: { entity: string; changes: readonly string[]; adds?: readonly string[] };
};

/** A sweep that failed part-way, with what it did change: `timedSweep` puts the counts on record, then fails the run. */
export class SweepIncomplete extends Error {
  constructor(
    message: string,
    readonly counts: Readonly<Record<string, number>>,
  ) {
    super(message);
    this.name = "SweepIncomplete";
  }
}

export const SWEEPS = {
  /** P1-13: daily at 03:00 UK time; 100,000 members fit well inside 15 min. */
  "points-expiry": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 15 * 60,
    audit: { entity: "memberships", changes: ["warned30", "warned7", "expired", "forfeited"] },
  },
  /** P2-10: daily at 07:00 UK time; only shops within 14 days of expiry or past it (a few hundred at most). */
  "plan-states": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 5 * 60,
    audit: { entity: "shops", changes: ["transitioned", "reminded14", "reminded7", "reminded1"] },
  },
  /** P2-12: daily at 03:45 UK time; at most 50 shops per run (their files, receipt rows, archive stamp). */
  "shops-archive": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 15 * 60,
    audit: { entity: "shops", changes: ["archived", "failed"] },
  },
  /** P1-17: daily at 04:00 UK time; read-only (it records issues, never changes business rows). */
  "integrity-check": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 15 * 60,
    // A run that only resolves issues changed rows too (P1-D close review).
    audit: { entity: "integrity_issues", changes: ["newIssues", "resolved"] },
  },
  /**
   * P2-03: daily at 03:30 UK time; one ranking per shop (~60 ms for a 50k-member shop on the scale seed). Readers
   * fall back to the live ranking after 26 h, so a late run is slower pages, never wrong ones.
   */
  "top-spenders": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 15 * 60,
    audit: { entity: "top_spender_snapshots", changes: ["shops"] },
  },
  /** P2-03: hourly; a handful of export files per run. */
  "customer-exports-sweep": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 120,
    audit: { entity: "customer_exports", changes: ["swept", "timedOut"] },
  },
  /** P2-13: hourly; a few DSAR export files per run, and any export whose job died. */
  "dsar-exports-sweep": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 120,
    audit: { entity: "data_requests", changes: ["swept", "timedOut"] },
  },
  /** P5-01: hourly; a self-service deletion whose job was lost is erased here (rare: normally none). */
  "deletions-backstop": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 300,
    audit: {
      entity: "data_requests",
      changes: ["erased", "refused", "overdue", "files"],
      adds: ["erased", "files"],
    },
  },
  /** P5-01 (C-314): daily at 08:20 UK time; alerts on open complaints within 7 days of their acknowledgement date. */
  "complaints-due": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 60,
    audit: { entity: "data_complaints", changes: ["due"] },
  },
  /** P2-13: every 15 minutes; a handful of recoveries a week, each one transaction. */
  "account-recoveries": {
    everySec: 900,
    graceSec: 900,
    maxRunSec: 120,
    audit: {
      entity: "account_recoveries",
      changes: ["completed", "failed", "expired", "forgotten"],
    },
  },
  /** P2-04: hourly; credentials left by invites that ended unaccepted (a few per run at most). */
  "staff-invites-sweep": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 120,
    audit: { entity: "staff_invites", changes: ["removed", "kept", "cleared"] },
  },
  /** P2-05: hourly; abandoned, stalled, released and past-retention uploads (a few files each). */
  "uploads-sweep": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 300,
    audit: { entity: "uploads", changes: ["expired", "stalled", "discarded", "restored"] },
  },
  /** P3-08: every minute; due announcements go out in pages of 100 members. */
  "announcements-send": {
    everySec: 60,
    graceSec: 120,
    maxRunSec: 50,
    audit: { entity: "announcements", changes: ["sent", "notSent"] },
  },
  /** P4-09: every minute; due platform broadcasts go out in pages of 100 shops. */
  "broadcasts-send": {
    everySec: 60,
    graceSec: 120,
    maxRunSec: 50,
    audit: { entity: "broadcasts", changes: ["sent"] },
  },
  /** P3-06: every 10 minutes; saved offers in their last day. */
  "offer-reminders": {
    everySec: 600,
    graceSec: 600,
    maxRunSec: 120,
    audit: { entity: "saved_offers", changes: ["reminded"] },
  },
  /** P3-10: daily at 06:00 UK time; birthday drafts for every shop that can create offers. */
  "suggestions-birthday": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 10 * 60,
    audit: { entity: "suggestions", changes: ["created", "expired", "withdrawn"] },
  },
  /** P3-10: daily at 06:30 UK time; win-back drafts by each shop's threshold. */
  "suggestions-winback": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 10 * 60,
    audit: { entity: "suggestions", changes: ["created", "expired", "withdrawn"] },
  },
  /**
   * P3-12: monthly, on the 1st at 09:00 UK time (31 days is the longest gap); chunks of 200 customers, one aggregate
   * read and one insert each, so 100,000 customers fit well inside 15 min.
   */
  "monthly-recap": {
    everySec: 31 * 86_400,
    graceSec: 6 * 3_600,
    maxRunSec: 15 * 60,
    audit: { entity: "monthly_recaps", changes: ["created", "pushed"] },
  },
  /**
   * P3-12: Mondays at 09:00 UK time (7 days apart); pages of 200 shops, one insert and their outbox rows each, so
   * thousands of owners are queued in seconds. The mails themselves go through the email queue and its budget.
   */
  "weekly-owner-email": {
    everySec: 7 * 86_400,
    graceSec: 6 * 3_600,
    maxRunSec: 10 * 60,
    audit: { entity: "weekly_owner_emails", changes: ["queued"] },
  },
  /**
   * P2-13 step F: daily at 04:15 UK time; keyset batches of 1,000 under a 10-minute budget (the next run carries
   * on), so a run that reaches the budget also shows as slow. One audit row with every category's count.
   */
  retention: {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 10 * 60,
    audit: {
      entity: "retention",
      changes: [
        ...PURGE_RULE_KEYS,
        "notificationMonths",
        "auditMonths",
        "auditMonthsRefused",
        "inactiveFlagged",
        "inactiveCleared",
        "listingPhotoFiles",
      ],
    },
  },
  /**
   * P5-07 step C: hourly at :12; one object per finished hour (a backlog of up to 500 hours a run after a pause). A
   * run that exported an hour writes its audit row.
   */
  "audit-export": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 10 * 60,
    audit: { entity: "audit_export_batches", changes: ["hours"] },
  },
  /**
   * P5-07 step C: daily at 05:40 UK time; every hour still in the database rebuilt and compared with its locked
   * object (a few seconds per 1,000 hours). Each run writes its audit row (the evidence the check ran).
   */
  "audit-verify": {
    everySec: 86_400,
    graceSec: 2 * 3_600,
    maxRunSec: 30 * 60,
    audit: { entity: "audit_export_batches", changes: ["objects", "problems"] },
  },
  /**
   * P5-12 step C2: hourly at :17; reads R2 and UptimeRobot usage (two HTTP calls, 10 s timeout each) and records the
   * readings as heartbeats. Changes no business rows, so it writes no audit row.
   */
  "provider-usage": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 60,
    audit: { entity: "job_heartbeats", changes: [] },
  },
  /** P2-15 step D: hourly; dead letters an admin owner retried that never reported back (a handful at most). */
  "failed-jobs-stuck": {
    everySec: 3_600,
    graceSec: 3_600,
    maxRunSec: 60,
    audit: { entity: "failed_jobs", changes: ["stuck"] },
  },
  /** P1-11: every 5 minutes. */
  /**
   * P4-08 rules 6 and 6b: every 5 minutes, ≤ 500 new device signals a run (keyset on `fraud_cursors`), each one or
   * two indexed counts, then the fraud.flag re-alert pass (P4-C close, ≤ 50 flags). A run that processed signals or
   * re-alerted a flag writes its audit row (S8).
   */
  "fraud-device": {
    everySec: 300,
    graceSec: 600,
    maxRunSec: 120,
    audit: { entity: "device_signals", changes: ["processed", "flagged", "realerted"] },
  },
  "requests-expire": {
    everySec: 300,
    graceSec: 600,
    maxRunSec: 120,
    audit: { entity: "point_requests", changes: ["expired"] },
  },
  "requests-remind": {
    everySec: 300,
    graceSec: 600,
    maxRunSec: 120,
    audit: { entity: "point_requests", changes: ["reminded"] },
  },
} as const satisfies Record<string, SweepDef>;

export type SweepName = keyof typeof SWEEPS;
export const SWEEP_NAMES = Object.keys(SWEEPS) as SweepName[];

export const sweepHeartbeat = (name: SweepName): string => `sweep:${name}`;
