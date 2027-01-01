import "server-only";

/** Every alert kind (P0-13). Its own module so the job registry can name them without importing delivery. */
export const ALERT_KINDS = [
  "auth.lockout",
  "outbox.stale",
  "outbox.lost",
  "error.unexpected",
  "health.db",
  "health.redis",
  "health.scheduler",
  "health.queue_lag",
  "health.failed_jobs",
  "health.disk",
  "health.backup",
  /** P0-15 C1b: the staging origin lock's daily refresh failed, alerted or stopped running. */
  "health.origin_firewall",
  /** P5-12 step D: a synthetic check (public pages, wallet with the test account) failed, or none ran for 30 min. */
  "health.synthetic",
  /** The demo owner's sign-in check (staging releases and demo resets, C-38) failed and hasn't passed since. */
  "health.demo_signin",
  "quota.email",
  "quota.email_month",
  "quota.sentry",
  /** P5-12: R2 storage across the account, or this month's Class A / B operations, at 70% of the free tier. */
  "quota.r2_storage",
  "quota.r2_ops",
  /** P5-12: UptimeRobot monitors at 70% of the free plan's 50. */
  "quota.uptime_monitors",
  /** C-24: an admin account was refused from an address outside ADMIN_IP_ALLOWLIST. */
  "auth.admin_ip_denied",
  /** Go-live point 3: many sign-in requests refused (origin, address or state): perhaps a wrong setting. 1 a day. */
  "signin.refusals",
  /** P1-01: no unique public code after every retry (shop code, member ID …); nothing was created. */
  "codes.exhausted",
  /** P1-10: a notice job could not read what it announces (e.g. the owner lost the role before it ran). */
  "notifications.undelivered",
  /** P1-10: fewer than 2 months of notifications (P2-13: or audit_logs) partitions exist ahead (ARCHITECTURE §4). */
  "health.partitions",
  /** P1-13: a scheduled sweep (points expiry, request expiry/reminder) is late or ran too long (sweeps.ts). */
  "health.sweep",
  /** P1-17: the nightly reconciliation found new mismatches (counts per check; details on the System page). */
  "integrity.issue",
  /** P2-13: a customer's data export failed (too large, or its job died); support answers it by hand in time. */
  "dsar.failed",
  /** P2-13: an approved account recovery failed its last check (e.g. the new address was taken during the hold). */
  "recovery.failed",
  /** P2-13: an erasure the admin queued was refused by its job (e.g. the account became a shop's only owner). */
  "erasure.refused",
  /**
   * P5-01 (plan §2 [12]): a deletion request still pending 5 days before its legal due date (one calendar month):
   * an admin's request waiting for "Erase now", or a self-service one the backstop couldn't finish.
   */
  "erasure.overdue",
  /** P3-07: a push service refused our pushes (400/403/413, a redirect): no retry, devices kept. 403 = VAPID key. */
  "push.refused",
  /** P2-16 (F1): `/join` confirmation mails hit their daily ceiling (or its counter is down); applications kept. */
  "email.application_ceiling",
  /** P2-16 K: redis-queue (noeviction: jobs, rate limits) uses ≥ 70% of its maxmemory; full = writes refused. */
  "health.redis_memory",
  /**
   * P4-08 (C-101): a new fraud flag (flag id, rule, severity only). Batched per 5 minutes like every kind; a
   * high-severity flag is never held back by the daily ceiling (S1) and is named in the subject line.
   */
  "fraud.flag",
  /**
   * P4-09 (plan §10 MUST 7): an admin owner scheduled a platform broadcast (broadcast id, send time, admin id): a
   * tripwire for a hijacked owner account, so a developer can cancel it (any admin owner may) before it sends.
   */
  "broadcast.scheduled",
  /**
   * P5-01 (C-314, design check [19]): a data protection complaint was made (its id only), so support logs it the
   * same working day; `complaint.ack_due`: unacknowledged complaints 7 days or less before their 30-day due date.
   */
  "complaint.received",
  "complaint.ack_due",
  /**
   * P5-07 step C (SECURITY §12, design check HIGH-2/MED-6): the audit chain doesn't match its write-once copy (the
   * daily `audit:verify`, or an export whose object exists with other bytes), or a month's rows don't match what was
   * exported. Critical: sent past the daily ceilings (`urgent`).
   */
  "audit.integrity",
  /** P5-07 (MED-6): the hourly audit export's watermark is more than 3 hours behind (or the bucket is missing). */
  "audit.export_lag",
  /** P5-07 (C-300, MED-6): the retention job left an audit month in place (not exported yet, or its count differs). */
  "audit.drop_refused",
  /**
   * P5-07 (plan row 7, MED-9): the sealed break-glass owner signed in (`..._sign_in`) or a password/code for it was
   * wrong (`..._failed`), or the CLI created or removed it (`..._changed`, step E2 LOW-6). Not raised through the
   * deduplicating alerter: each one is an `email:ops-alert` outbox row written in the event's own transaction, retried
   * by the queue. Sign-ins and changes are one email each; failures at most one per account per 15 minutes, with the
   * folded count (step E2, MED-4).
   */
  "auth.break_glass_sign_in",
  "auth.break_glass_failed",
  "auth.break_glass_changed",
  /**
   * P5-14 (docs/plans/fu-A-mfareset.md rule 6): an admin owner reset a shop owner's or staff member's two-step. Every
   * one is emailed: an `email:staff-second-factor-alert` outbox row in the reset's transaction, never deduplicated.
   */
  "auth.staff_second_factor_reset",
  /**
   * P5-14 (docs/plans/fu-A-pwreset.md rule 9): a shop owner or an admin chose a new password with an emailed link. Every
   * one is emailed: an `email:password-changed-alert` outbox row in the change's transaction, never deduplicated.
   */
  "auth.password_reset",
  /** P5-14 (rule 8): the 40th self-service password link in 24 h, then the 60th and 80th. */
  "auth.password_reset_volume",
  /** P5-14 (rule 8): the 100th, the last until the oldest are a day old. Its own kind, never folded into the ones above. */
  "auth.password_reset_stopped",
  // W7 (C-327): Google Play reviewers' sign-in: switched on, 10 failed tries in a day, turned off by 100, and a session
  // left while it is off.
  "auth.review_access_on",
  "auth.review_failures",
  "auth.review_stopped",
  "auth.review_session",
  /** P5-14: ≥ 70 % of today's share of Resend's 100: password links go through Resend only. */
  "quota.email_resend",
  /** P5-14: Resend refuses mail, so a password link waits (up to 2 h from its request). Raised at its first wait. */
  "email.password_link_delayed",
  // New kinds go just above this line: tests/integration/alerts.test.ts raises them in list order (CI 47676721065).
  /** Sent once a day at most: the daily alert ceiling was reached; later alerts are in the log only. */
  "alert.ceiling",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
