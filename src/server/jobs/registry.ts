import "server-only";
import { z } from "zod";
import { ADMIN_OWNER_ALERTS, ADMIN_OWNER_CHANGES, ADMIN_TEAM_ROLES } from "@/lib/admin-team";
import { PLAY } from "@/lib/game/plausibility";
import { GAME_FLAG_REASONS, type GameFlagReason } from "@/lib/game/sessions";
import { KIT_KINDS } from "@/lib/kit";
import { PASSWORD_RESET_MAIL_REASONS, PASSWORD_RESET_ROLES } from "@/lib/password-reset";
import { REALTIME_EVENTS } from "@/lib/realtime/events";
import { STAFF_RESET_CHECKS } from "@/lib/staff-second-factor";
import { LOCKOUT_REASONS } from "@/server/emails/lockout-reasons";
import { ALERT_KINDS } from "@/server/ops/alert-kinds";
import { parseRealtimeEvent, REALTIME_TARGET } from "@/server/realtime/events";

/**
 * Queue registry (P0-04, ARCHITECTURE §6). Every queue, its worker concurrency and the payload schema of each
 * job it accepts live here, so `enqueue` and the workers are typed from one source. Later tasks add jobs.
 */
export const QUEUES = {
  notifications: { concurrency: 10 },
  email: { concurrency: 5 },
  images: { concurrency: 2 },
  pdf: { concurrency: 2 },
  "share-cards": { concurrency: 2 },
  fraud: { concurrency: 4 },
  scheduled: { concurrency: 1 },
  /** P2-03: owners' customer CSV exports (one at a time per worker: big shops read many batches). */
  exports: { concurrency: 1 },
  /** P4-07: Stack the Gold bonuses (one small ledger row each). */
  game: { concurrency: 4 },
} as const;

export type QueueName = keyof typeof QUEUES;

/**
 * The scheduler heartbeat's job name. Lives here, not in handlers.ts: the web's readiness route reads it through
 * health-monitor.ts, and handlers.ts pulls in every worker handler (P1-12: the PDF renderer is worker-only).
 */
export const HEARTBEAT_NAME = "scheduled:heartbeat";
export const QUEUE_NAMES = Object.keys(QUEUES) as QueueName[];

/**
 * One job: its payload schema at the current version `v`, and the upgrade chain from every older version
 * (`upgrades[k]` turns a version-k payload into version k + 1). See envelope.ts for how workers use it.
 */
/**
 * Who a job runs as (P0-20, C-30):
 *  - `system`: cross-tenant work under the handler's own systemScope (moz_worker). Only the identity layer or
 *    the system may produce one (writeOutbox refuses a tenant scope), so a request can never get a payload of
 *    its choosing run with BYPASSRLS.
 *  - `tenant`: produced by a customer/shop/admin request; the worker rebuilds that request's scope from the
 *    outbox row and passes it to the handler, whose queries then run under RLS like the request's did.
 * `publicProducer` (system jobs only, P2-08): an anonymous request (public scope) may produce it too. Kept to jobs
 * whose handler only acts on the row the same transaction wrote and is safe to repeat; the outbox RLS policy
 * `outbox_public_append` (0052) names each such job, so the database refuses any other.
 */
export type JobRunAs = "system" | "tenant";

export type JobDef<S extends z.ZodType = z.ZodType, R extends JobRunAs = JobRunAs> = {
  v: number;
  schema: S;
  runAs: R;
  publicProducer?: true;
  upgrades?: Readonly<Record<number, (data: unknown) => unknown>>;
};

export function defineJob<S extends z.ZodType, R extends JobRunAs = "system">(
  schema: S,
  opts: {
    v?: number;
    runAs?: R;
    publicProducer?: true;
    upgrades?: Readonly<Record<number, (data: unknown) => unknown>>;
  } = {},
): JobDef<S, R> {
  const v = opts.v ?? 1;
  if (!Number.isInteger(v) || v < 1) throw new Error(`Job version must be a positive integer`);
  for (let from = 1; from < v; from++) {
    if (!opts.upgrades?.[from])
      throw new Error(`Job version ${String(v)} lacks upgrade ${String(from)}`);
  }
  const runAs = (opts.runAs ?? "system") as R;
  if (opts.publicProducer && runAs !== "system") {
    throw new Error("Only a system job may allow public producers");
  }
  return {
    v,
    schema,
    runAs,
    ...(opts.publicProducer ? { publicProducer: true as const } : {}),
    ...(opts.upgrades ? { upgrades: opts.upgrades } : {}),
  };
}

/** P1-10: a realtime hint for up to 100 channels (ids only; re-validated against the event schema). */
const PUBLISH = z
  .object({
    targets: z.array(REALTIME_TARGET).min(1).max(100),
    event: z
      .object({ type: z.enum(REALTIME_EVENTS), data: z.record(z.string(), z.unknown()) })
      .strict()
      .refine((e) => parseRealtimeEvent(e) !== null, "not a valid realtime event"),
  })
  .strict();

/** P1-10: an email for a notification on the email budget list (template from P2-11). */
const NOTIFICATION_EMAIL = z
  .object({ notificationId: z.uuid(), userId: z.uuid(), createdAt: z.iso.datetime() })
  .strict();

/**
 * P3-07: push one `notify()` / `notifyMarketing()` call's notifications to the recipients' own devices. Ids and their
 * shared creation time (the partition key) only: never an endpoint (security design MUST 5).
 */
const PUSH = z
  .object({ notificationIds: z.array(z.uuid()).min(1).max(100), createdAt: z.iso.datetime() })
  .strict();

/** P1-12: render one receipt's PDF (ids only; the row is read under the producing scope). */
const RECEIPT_PDF = z.object({ receiptId: z.uuid() }).strict();
const KIT_PDF = z.object({ kind: z.enum(KIT_KINDS) }).strict();

/**
 * P4-08 (plan §4, design check M7): an admin's money or team action on one flag. The flag id only: the worker re-reads
 * the flag under the admin's scope, checks it still waits for this action and takes every target from the flag row.
 */
const FLAG_ACTION = z.object({ flagId: z.uuid() }).strict();

/** P1-12: the same-device rule for one approved award (ids only; the parties are read under the approver's scope). */
const AWARD_CHECK = z.object({ receiptId: z.uuid(), requestId: z.uuid() }).strict();

/**
 * P3-11: a referral's device screen (written by the join that attributed it, under the friend's scope) and a referral
 * fraud flag: from a join (the friend's new membership, under their scope) or a reversed qualifying award (the
 * referral, under the reversing team member's scope). Ids and a rule name only.
 */
const REFERRAL_SCREEN = z.object({ referralId: z.uuid() }).strict();
const REFERRAL_FLAG = z.discriminatedUnion("entity", [
  z
    .object({
      entity: z.literal("membership"),
      membershipId: z.uuid(),
      rule: z.enum(["referral_unknown_code", "referral_other_shop", "referral_self"]),
    })
    .strict(),
  z
    .object({
      entity: z.literal("referral"),
      referralId: z.uuid(),
      rule: z.literal("referral_award_reversed"),
    })
    .strict(),
]);

/**
 * P4-07: a refused Stack the Gold score (plan §3, design check SHOULD 4 and 10). Written under the player's scope by
 * the submit that refused it; the flag names the player and the UK day (one a day per rule), the session when the
 * player has one. Numbers only: why, the claimed score, game time and drop count.
 */
export { GAME_FLAG_REASONS, type GameFlagReason };
const GAME_FLAG = z
  .object({
    sessionId: z.uuid().nullable(),
    ukDay: z.iso.date(),
    reason: z.enum(GAME_FLAG_REASONS),
    score: z.int().min(0).max(PLAY.maxScore),
    gameMs: z.int().min(0),
    drops: z.int().min(0).max(PLAY.maxDrops),
  })
  .strict();

/** P4-08 rule 8: a scored game whose perfect-drop pattern needs a look (the session id only; the job re-reads it). */
const GAME_SCORE_CHECK = z.object({ sessionId: z.uuid() }).strict();

/**
 * P4-08 rule 10: a points request made further than 3.0 km from its shop (the request id and the distance rounded to
 * 0.1 km; the customer's position never leaves the request service, design check S4).
 */
const REQUEST_DISTANCE = z
  .object({
    requestId: z.uuid(),
    distanceKm: z
      .number()
      .min(0)
      .max(25_000)
      .refine((n) => Math.round(n * 10) / 10 === n, "distanceKm is rounded to 0.1 km"),
  })
  .strict();

/** P2-15 step D: one dead letter's retry or discard (ids and the request's retry count only). */
const FAILED_JOB_ACTION = z
  .object({
    failedJobId: z.uuid(),
    action: z.enum(["retry", "discard"]),
    retryCount: z.number().int().min(0),
  })
  .strict();

export const JOBS = {
  notifications: {
    /**
     * P1-10: publish a realtime event to Redis pub/sub. Two names for one handler because the outbox pairs a
     * job's producer with how it runs (C-30): `publish` from request scopes, `publish-system` from jobs.
     */
    publish: defineJob(PUBLISH, { runAs: "tenant" }),
    "publish-system": defineJob(PUBLISH),
    /**
     * P3-07: the push channel (src/server/jobs/push-dispatch.ts). `push` from request scopes (the handler
     * pushes only what that scope may write), `push-system` from jobs.
     */
    push: defineJob(PUSH, { runAs: "tenant" }),
    "push-system": defineJob(PUSH),
    /** C-58: one in-app notice per current member after a programme save that changes rewards/milestones. */
    /**
     * P2-12: the closure notice to each current member of a shop an admin owner closed, in bounded pages (deduped
     * `shop-closing:<shop>`, so a retry sends nothing twice). Written by the closing admin owner; it reads and
     * sends as the system, with the closed check as its only wall (notifications/shop-closing.ts).
     */
    "shop-closing": defineJob(z.object({ shopId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P3-08: "Send now" for an announcement (the minute sweep sends scheduled ones). Produced by the owner's request;
     * the job acts only on that shop's announcement.
     */
    announcement: defineJob(z.object({ announcementId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P4-09: "Send now" for a platform broadcast (the minute sweep sends scheduled ones). Produced by the admin owner's
     * request; the worker re-checks that scope, then sends as the system (every shop's team), re-reading the row.
     */
    broadcast: defineJob(z.object({ broadcastId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P3-08 step B: an offer published with `notify` that starts at once (a later start goes by the minute sweep).
     * Produced by the publishing manager's request; acts only on that shop's offer.
     */
    offer_new: defineJob(z.object({ offerId: z.uuid() }).strict(), { runAs: "tenant" }),
    /** P3-06: gives a private offer to the consenting members of its target (ids only; the target is a row). */
    "private-offer": defineJob(z.object({ offerId: z.uuid() }).strict(), { runAs: "tenant" }),
    /** P3-03: private feedback arrived, whatever its rating. The job reads the row to decide on an alert. */
    "feedback-received": defineJob(z.object({ feedbackId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /**
     * P2-13 (plan §4 [7] [8]): an approved account recovery's in-app notices: the customer (Cancel in Me) and every
     * admin owner. Produced by the approving admin; the job writes them as the system.
     */
    "account-recovery-approved": defineJob(z.object({ recoveryId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /**
     * P4-04 (plan §6, D7): a moderation decision's notices (reporters' outcome, the seller's notice and appeal link,
     * an appeal's answer). Produced by the deciding moderator's request; the job checks it is that moderator and
     * writes the notices as the system. Ids only.
     */
    "moderation-notice": defineJob(
      z
        .object({
          actionId: z.uuid(),
          appeal: z.object({ appealId: z.uuid(), restored: z.boolean() }).strict().optional(),
        })
        .strict(),
      { runAs: "tenant" },
    ),
    "loyalty-change-notice": defineJob(
      z
        .object({ shopId: z.uuid(), version: z.number().int().min(1), savedAt: z.iso.datetime() })
        .strict(),
      { runAs: "tenant" },
    ),
  },
  email: {
    /** P1-10: email channel of `notify()` (budget-list types only); placeholder until P2-11's templates. */
    notification: defineJob(NOTIFICATION_EMAIL, { runAs: "tenant" }),
    "notification-system": defineJob(NOTIFICATION_EMAIL),
    /**
     * P2-11: a staff invite whose mail was over the day's email budget (ids only; the job makes a fresh token when
     * it sends). Produced by the inviting owner's request, so it runs under that owner's scope.
     */
    "staff-invite": defineJob(z.object({ inviteId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P2-15: an admin invite (`join`) or the re-enrolment link after a second-factor reset (ids only; the job mints
     * the token it mails). Produced by the inviting or resetting admin owner, so it runs under that owner's scope.
     */
    "admin-invite": defineJob(z.object({ inviteId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P2-15 (design check MEDIUM 9): "your admin role changed" / "you were removed" to that admin (the address is read
     * at send). Produced by the changing owner.
     */
    "admin-team-notice": defineJob(
      z.discriminatedUnion("notice", [
        z
          .object({
            userId: z.uuid(),
            notice: z.literal("role-changed"),
            role: z.enum(ADMIN_TEAM_ROLES),
          })
          .strict(),
        z.object({ userId: z.uuid(), notice: z.literal("removed") }).strict(),
      ]),
      { runAs: "tenant" },
    ),
    /**
     * P2-15 (MEDIUM 9), one job per owner since P5-14: each other active admin owner of the moment hears of an owner
     * invited, made, demoted or removed, and of a second factor reset. Only read for jobs already queued, written by the
     * release before: `admin-owner-alert`, `admin-owner-changed`, `staff-second-factor-owner-alert` and
     * `password-changed-owner-alert`.
     */
    "admin-owner-notice": defineJob(
      z.object({ event: z.enum(ADMIN_OWNER_ALERTS), ownerId: z.uuid() }).strict(),
      { runAs: "tenant" },
    ),
    "admin-owner-alert": defineJob(
      z
        .object({
          event: z.enum(ADMIN_OWNER_ALERTS).extract(["owner_invited", "second_factor_reset"]),
          exceptUserId: z.uuid(),
        })
        .strict(),
      { runAs: "tenant" },
    ),
    "admin-owner-changed": defineJob(
      z
        .object({
          change: z.enum(ADMIN_OWNER_CHANGES),
          userId: z.uuid(),
          exceptUserId: z.uuid(),
        })
        .strict(),
      { runAs: "tenant" },
    ),
    /**
     * P5-14: a shop member's two-step reset (ids and the check's answers only). The person's 24 h link (the job makes the
     * token it mails), one notice per other owner of a shop they work at, and the alert to both developers. All written
     * by the admin owner who reset them, in the reset's transaction.
     */
    "staff-second-factor-link": defineJob(z.object({ inviteId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    "staff-second-factor-notice": defineJob(
      z.object({ ownerId: z.uuid(), shopId: z.uuid(), userId: z.uuid() }).strict(),
      { runAs: "tenant" },
    ),
    "staff-second-factor-owner-alert": defineJob(z.object({ exceptUserId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    "staff-second-factor-alert": defineJob(
      z
        .object({
          shopId: z.uuid(),
          userId: z.uuid(),
          inviteId: z.uuid(),
          numberLost: z.boolean(),
          checkedBy: z.enum(STAFF_RESET_CHECKS),
          at: z.iso.datetime(),
        })
        .strict(),
      { runAs: "tenant" },
    ),
    /**
     * P5-14: a password link (ids only; the job makes the token it mails), why there is none, and who hears that a
     * password was changed. Written by the identity layer, before there is a session, so they run as the system. A
     * worker of the release before keeps names it doesn't know for the new one.
     */
    "password-reset-link": defineJob(z.object({ resetId: z.uuid(), userId: z.uuid() }).strict()),
    /**
     * The same link, sent by an admin owner ("Send password link"): written by their request, so it runs as them. The
     * handler acts only on a link that admin sent that person.
     */
    "password-reset-admin-link": defineJob(
      z.object({ resetId: z.uuid(), userId: z.uuid() }).strict(),
      { runAs: "tenant" },
    ),
    "password-reset-refused": defineJob(
      z.object({ userId: z.uuid(), reason: z.enum(PASSWORD_RESET_MAIL_REASONS) }).strict(),
    ),
    "password-changed": defineJob(z.object({ userId: z.uuid() }).strict()),
    "password-changed-notice": defineJob(
      z.object({ ownerId: z.uuid(), shopId: z.uuid(), userId: z.uuid() }).strict(),
    ),
    /** One other admin owner hears that an admin's password was changed (`admin-owner-notice`, as the system). */
    "password-changed-owner-notice": defineJob(z.object({ ownerId: z.uuid() }).strict()),
    "password-changed-owner-alert": defineJob(z.object({ exceptUserId: z.uuid() }).strict()),
    "password-changed-alert": defineJob(
      z
        .object({
          userId: z.uuid(),
          resetId: z.uuid(),
          role: z.enum(PASSWORD_RESET_ROLES).exclude(["staff"]),
          channel: z.enum(["self", "admin"]),
          at: z.iso.datetime(),
        })
        .strict(),
    ),
    /** P2-13: a ready DSAR export's mail (the request id only; the job mints the link token when it sends). */
    "data-export-ready": defineJob(z.object({ requestId: z.uuid() }).strict()),
    /**
     * P2-13 (plan §4): an account recovery's confirm link to the NEW address (the request id only; the job mints the
     * token when it sends). Produced by the opening admin, so it runs under that admin's scope.
     */
    "account-recovery-confirm": defineJob(z.object({ recoveryId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /**
     * P2-13: the approved recovery's notice to the OLD address, with its cancel link (minted when it sends).
     * Produced by the approving admin.
     */
    "account-recovery-notice": defineJob(z.object({ recoveryId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /** P2-13: "your login email changed" to the old address (kept on the row until sent) or the new one. */
    "account-email-changed": defineJob(
      z.object({ recoveryId: z.uuid(), to: z.enum(["old", "new"]) }).strict(),
    ),
    /**
     * P2-13 (plan §6): "your account has been deleted" to the erased account's old address, which waits in
     * `erasure_notices` (never in a payload) until this mail goes.
     */
    /**
     * P5-01: "your mobile number changed" to the customer's own address, written by their profile edit. Tenant: the
     * worker sends it as that customer (no id or number in the payload).
     */
    "account-phone-changed": defineJob(z.object({}).strict(), { runAs: "tenant" }),
    "deletion-confirmed": defineJob(z.object({ requestId: z.uuid() }).strict()),
    /**
     * P2-08: the "application received" mail for a `/join` application, written by the anonymous request in the
     * application's own transaction (so an email outage never loses it). The handler reads the row as the system
     * and sends at most once (`confirmation_sent_at`).
     */
    "application-received": defineJob(z.object({ applicationId: z.uuid() }).strict(), {
      publicProducer: true,
    }),
    /** P0-19/P0-18: tell a staff/admin owner their account was locked (written to the outbox with the audit row). */
    /**
     * P2-09: the activation mail with the owner invite link (ids only; the job mints the token it sends, as
     * `staff-invite`). Produced by the activating admin, so it runs under that admin's scope.
     */
    "shop-activated": defineJob(z.object({ inviteId: z.uuid() }).strict(), { runAs: "tenant" }),
    /** P2-09: tell an applicant their application was declined (the reason is read from the row). */
    "application-rejected": defineJob(z.object({ applicationId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /**
     * P2-09: the invoice mail, queued by the `pdf:invoice` job once its PDF is stored (`emailed_at` claimed in the
     * same transaction), so it is a system job.
     */
    "invoice-issued": defineJob(z.object({ invoiceId: z.uuid() }).strict()),
    /** IC-5: the same mail for an invoice not in pounds; a release from before IC-5 doesn't know the name. */
    "invoice-issued-intl": defineJob(z.object({ invoiceId: z.uuid() }).strict()),
    /** P5-07 (HIGH-3): "a passkey was added / removed" to the account (id only; the address is read at send). */
    "passkey-changed": defineJob(
      z.object({ userId: z.uuid(), change: z.enum(["added", "removed"]) }).strict(),
    ),
    "staff-lockout": defineJob(
      z.object({ userId: z.uuid(), reason: z.enum(LOCKOUT_REASONS) }).strict(),
    ),
    /**
     * P3-12: one owner's weekly email for one shop and week (ids and the Monday only), queued by the Monday job with
     * its `weekly_owner_emails` row. The send re-reads the row, the shop and the owner; the KPIs are read at send time.
     */
    "weekly-owner": defineJob(
      z.object({ shopId: z.uuid(), userId: z.uuid(), weekOf: z.iso.date() }).strict(),
    ),
    /** P0-13 (C-22): a deduplicated security/ops alert raised in a web process, emailed to both developers. */
    "ops-alert": defineJob(
      z
        .object({
          kind: z.enum(ALERT_KINDS),
          category: z.enum(["security", "ops"]),
          suppressed: z.number().int().min(0),
          summary: z.boolean(),
          at: z.iso.datetime(),
          detail: z.record(z.string(), z.unknown()),
        })
        .strict(),
    ),
  },
  images: {
    /**
     * P2-05: one submitted upload through the pipeline (ids only; the shop, purpose and pinned ETag come from the
     * row). Produced by the submitting request, so it runs under that team member's scope.
     */
    process: defineJob(z.object({ uploadId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P3-04: a banner from the builder (the upload id only; its spec is the row's `render_spec`), written by
     * `renderBannerAction` under the requesting team member's scope.
     */
    "offer-banner": defineJob(z.object({ uploadId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P4-01 (plan §9 MUST 6): brings these listing photos' public copies in line with their listings (ids only; a
     * photo is public exactly while an active listing names it). Written by the listing change that moved them
     * (before and after an edit: at most 10), under the seller's (or, P4-04, the moderator's) scope.
     */
    "listing-photos": defineJob(
      z.object({ uploadIds: z.array(z.uuid()).min(1).max(10) }).strict(),
      { runAs: "tenant" },
    ),
  },
  pdf: {
    /** P1-12: a receipt's PDF into the private bucket (written by the approval, or by a download that found none). */
    receipt: defineJob(RECEIPT_PDF, { runAs: "tenant" }),
    /** P2-06: one QR & NFC kit file (the kind only; the shop and its content come from the producer's scope). */
    kit: defineJob(KIT_PDF, { runAs: "tenant" }),
    /** P2-09: an invoice's PDF into the private bucket (written by the activation or renewal that issued it). */
    invoice: defineJob(z.object({ invoiceId: z.uuid() }).strict(), { runAs: "tenant" }),
    /** IC-5 (H1): invoices and credit notes not in pounds; a release from before IC-5 would print "£" on them. */
    "invoice-intl": defineJob(z.object({ invoiceId: z.uuid() }).strict(), { runAs: "tenant" }),
    "credit-note-intl": defineJob(z.object({ creditNoteId: z.uuid() }).strict(), {
      runAs: "tenant",
    }),
    /** P2-12 (C-133): a credit note's PDF into the private bucket (written by the issue, or a download that found none). */
    "credit-note": defineJob(z.object({ creditNoteId: z.uuid() }).strict(), { runAs: "tenant" }),
    /** P2-14: an NFC tag batch's tags and printable sheet (written by the admin owner/support who created it). */
    "tag-batch": defineJob(z.object({ batchId: z.uuid() }).strict(), { runAs: "tenant" }),
  },
  "share-cards": {},
  fraud: {
    /** P1-12 (PRODUCT §5): flag an award to a customer account seen on the approver's device. */
    "award-check": defineJob(AWARD_CHECK, { runAs: "tenant" }),
    /** P3-11 (PRODUCT §10): self-referral by the same device → the referral is rejected and flagged. */
    "referral-screen": defineJob(REFERRAL_SCREEN, { runAs: "tenant" }),
    /** P3-11: an abuse case at join (unknown, other shop's or own code) or a reversed qualifying award. */
    "referral-flag": defineJob(REFERRAL_FLAG, { runAs: "tenant" }),
    /** P4-07: a Stack the Gold score refused (forged, replayed, too fast, expired) → one flag per player and UK day. */
    "game-flag": defineJob(GAME_FLAG, { runAs: "tenant" }),
    /** P4-08 rule 8: written by the submit that scored a game with a suspicious perfect-drop pattern (player scope). */
    "game-score-check": defineJob(GAME_SCORE_CHECK, { runAs: "tenant" }),
    /** P4-08 rule 10: written by a points request > 3.0 km from its shop, only when the customer added a position. */
    "request-distance": defineJob(REQUEST_DISTANCE, { runAs: "tenant" }),
    /** P4-08: reverse the flagged receipt's award (the shop's reversal core), then `reversed`. */
    "flag-reverse": defineJob(FLAG_ACTION, { runAs: "tenant" }),
    /** P4-08: deactivate the flagged team member at the flag's shop (sessions end), tell its owners, `staff_suspended`. */
    "flag-staff-suspend": defineJob(FLAG_ACTION, { runAs: "tenant" }),
    /** P4-08: the admin's message (from the flag row) to the flag's shop's owners, in the inbox. */
    "flag-contact": defineJob(FLAG_ACTION, { runAs: "tenant" }),
    /** P4-08 (C-307): take the flagged scored game session off the board, then `session_voided` (no claw-back, H3). */
    "game-void": defineJob(FLAG_ACTION, { runAs: "tenant" }),
  },
  scheduled: {
    /** Proves the scheduler and worker are alive; writes job_heartbeats.last_run_at. */
    heartbeat: defineJob(z.object({}).strict()),
    /** P0-18: alerts on outbox rows waiting > 2 min and prunes completed rows past retention. */
    "outbox-sweep": defineJob(z.object({}).strict()),
    /** P1-10: keep monthly notifications (and, P2-13, audit_logs) partitions 3 months ahead (ARCHITECTURE §4). */
    "partitions-ensure": defineJob(z.object({}).strict()),
    /** P1-11: expire open points requests 24 h after `requested_at` and tell the customer. */
    "requests-expire": defineJob(z.object({}).strict()),
    /** P1-11: remind the shop's team once about a request pending for 30 min. */
    "requests-remind": defineJob(z.object({}).strict()),
    /** P1-13: daily points expiry (warnings 30/7 days before, rolling expiry, left-membership forfeit). */
    "points-expiry": defineJob(z.object({}).strict()),
    /**
     * P4-08 rules 6 and 6b: every 5 minutes, device signals first seen since the `fraud_cursors` bookmark (≤ 500 a
     * run): many customer accounts on one device key, a user's daily signal cap.
     */
    "fraud-device": defineJob(z.object({}).strict()),
    /** P1-17: nightly data-integrity reconciliation (read-only; issues to integrity_issues, Sentry, alert). */
    "integrity-check": defineJob(z.object({}).strict()),
    /** P2-03: nightly "Top 10% by spend (90 days)" snapshot per shop for the Customers page (migration 0041). */
    "top-spenders": defineJob(z.object({}).strict()),
    /** P2-03: hourly, removes customer export files after 24 h and fails exports whose job never finished. */
    "customer-exports-sweep": defineJob(z.object({}).strict()),
    /** P2-13: hourly, deletes DSAR export files 7 days after ready and fails exports whose job never finished. */
    "dsar-exports-sweep": defineJob(z.object({}).strict()),
    /**
     * P5-01: hourly, erases a customer's own deletion request still pending an hour on (its job was lost), as the
     * system through the same routine; alerts on any deletion request 5 days before its due date.
     */
    "deletions-backstop": defineJob(z.object({}).strict()),
    /** P5-01 (C-314): daily, one ops alert for open complaints within 7 days of (or past) their acknowledgement date. */
    "complaints-due": defineJob(z.object({}).strict()),
    /**
     * P2-13: every 15 minutes, completes approved account recoveries past their 72 h hold, cancels those whose new
     * address wasn't confirmed in time, and forgets old addresses kept past 7 days.
     */
    "account-recoveries": defineJob(z.object({}).strict()),
    /** P2-04: hourly, takes back the password an unaccepted, ended staff invite gave an account. */
    "staff-invites-sweep": defineJob(z.object({}).strict()),
    /**
     * P2-05: hourly, expires abandoned uploads (≤ 24 h, their incoming object deleted), fails stalled ones, and
     * deletes the files of released, never-used and past-retention images (receipt photos after 12 months).
     */
    "uploads-sweep": defineJob(z.object({}).strict()),
    /**
     * P2-13 step F (COMPLIANCE §2.6): daily retention purge: row rules in keyset batches, notifications months past
     * 12 months (C-90), inactive-account review flags. Counts only in its audit row.
     */
    retention: defineJob(z.object({}).strict()),
    /**
     * P5-07 step C (SECURITY §12): hourly, each finished UTC hour of audit rows to the write-once audit bucket as one
     * hash-chained object (watermark + anchors in `audit_export_batches`); lag alert past 3 hours.
     */
    "audit-export": defineJob(z.object({}).strict()),
    /** P5-07 step C (HIGH-2): daily, the database rebuilt against the locked bucket's objects; critical alert. */
    "audit-verify": defineJob(z.object({}).strict()),
    /**
     * P2-12 (PRODUCT §15, C-99): daily, archives closed shops 30 days after closing (files, then receipt rows,
     * then the `archived_at` stamp).
     */
    "shops-archive": defineJob(z.object({}).strict()),
    /**
     * P1-17: an admin owner's on-demand run. Queued with the admin's scope (a request never holds a SystemScope);
     * the worker checks that scope again, then runs the same reconciliation as the nightly job.
     */
    "integrity-check-requested": defineJob(z.object({}).strict(), { runAs: "tenant" }),
    /**
     * P3-08: every minute, each announcement and offer notification due by now goes out (push + inbox; consent checked
     * at send time).
     */
    "announcements-send": defineJob(z.object({}).strict()),
    /** P4-09: every minute, each platform broadcast due by now goes out (a crashed send resumes from its cursor). */
    "broadcasts-send": defineJob(z.object({}).strict()),
    /** P3-06: every 10 minutes, one reminder per saved offer that ends soon. */
    "offer-reminders": defineJob(z.object({}).strict()),
    /** P3-10: daily at 06:00 UK, birthday drafts (7 days ahead) into each shop's Suggestions inbox. */
    "suggestions-birthday": defineJob(z.object({}).strict()),
    /** P3-10: daily at 06:30 UK, win-back drafts (shop threshold 30/60/90 days) into each shop's Suggestions inbox. */
    "suggestions-winback": defineJob(z.object({}).strict()),
    /** P3-12: on the 1st at 09:00 UK, last UK month's recap (Me + one marketing push) for each customer with a visit. */
    "monthly-recap": defineJob(z.object({}).strict()),
    /** P3-12: Mondays at 09:00 UK, one weekly email per owner of each eligible shop (fan-out to `email:weekly-owner`). */
    "weekly-owner-email": defineJob(z.object({}).strict()),
    /** P2-10: daily plan states (expiring → grace → restricted, renewals back to active) and reminders 14/7/1. */
    "plan-states": defineJob(z.object({}).strict()),
    /**
     * P2-10: the same run for one shop, queued by a renewal (admin owner/finance scope, re-checked by the worker)
     * so a shop renewed in grace or restricted is stored as active at once, not the next morning. The handler runs the
     * sweep under JOBS_SCOPE (cross-shop rows) only after re-checking the queued scope is an admin owner/finance; any
     * other producer (a shop scope, support) is refused (P2-B close security L3; plan-states.test.ts).
     */
    "plan-state-shop": defineJob(z.object({ shopId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P2-15 step D: an admin owner's retry or discard of one dead letter (System page), queued with the row's change.
     * The worker re-checks the owner's scope and acts only on the matching `retrying` / `discarded` row (replay-safe).
     */
    "failed-job-action": defineJob(FAILED_JOB_ACTION, { runAs: "tenant" }),
    /** P2-15 step D: hourly, dead letters `retrying` for over 6 h go back to `failed` ("Retry didn't report back"). */
    "failed-jobs-stuck": defineJob(z.object({}).strict()),
    /** P5-12 step C2: hourly, R2 storage + operations and the UptimeRobot monitor count (free-tier 70% alerts). */
    "provider-usage": defineJob(z.object({}).strict()),
  },
  exports: {
    /** P2-03: an owner's customer list CSV (the export id only; shop and requester come from the row). */
    "customer-list": defineJob(z.object({ exportId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P2-13: a customer's DSAR export (the request id only; the user comes from the row). Runs as the admin or the
     * customer who asked, re-checked against the row; the data is read by the worker role.
     */
    "dsar-export": defineJob(z.object({ requestId: z.uuid() }).strict(), { runAs: "tenant" }),
    /**
     * P2-13 (plan §6): the erasure of the account a pending deletion request names (the request id only). Queued by
     * an admin owner's "Erase now" (P5-01: the customer's own deletion), and runs as them, re-checked.
     */
    "customer-erase": defineJob(z.object({ requestId: z.uuid() }).strict(), { runAs: "tenant" }),
  },
  game: {
    /**
     * P4-07: pay a pending Stack the Gold bonus (the session id only; written by the player's submit, run as them and
     * re-checked against their own session; paid by the worker role, idempotent).
     */
    "reward-pay": defineJob(z.object({ sessionId: z.uuid() }).strict(), { runAs: "tenant" }),
  },
} as const satisfies Record<QueueName, Record<string, JobDef>>;

export type JobName<Q extends QueueName> = keyof (typeof JOBS)[Q] & string;
type Schema<Q extends QueueName, N extends JobName<Q>> =
  (typeof JOBS)[Q][N] extends JobDef<infer S> ? S : never;
export type JobPayload<Q extends QueueName, N extends JobName<Q>> = z.input<Schema<Q, N>>;

export function jobDef(queue: QueueName | (string & {}), name: string): JobDef | undefined {
  if (!Object.hasOwn(JOBS, queue)) return undefined;
  const jobs: Record<string, JobDef> = JOBS[queue as QueueName];
  return Object.hasOwn(jobs, name) ? jobs[name] : undefined;
}

/** Retries with exponential backoff (2 s, 4 s, …); after the last attempt the job goes to failed_jobs. */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 1_000 },
  // Failed jobs live in failed_jobs (Postgres); Redis keeps them a week for debugging.
  removeOnFail: { age: 7 * 24 * 60 * 60 },
} as const;
