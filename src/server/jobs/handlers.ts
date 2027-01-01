import "server-only";
import { sendStaffLockoutEmail } from "@/server/auth/lockout-email";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { sendLoyaltyChangeNotices } from "@/server/notifications/loyalty-notice";
import { reportUnexpected } from "@/server/observability/sentry";
import { deliverAlertEmail } from "@/server/ops/alerts";
import { checkProviderUsage } from "@/server/ops/provider-usage";
import {
  type SweepDef,
  SweepIncomplete,
  type SweepName,
  SWEEPS,
  sweepHeartbeat,
} from "@/server/ops/sweeps";
import { deliverRealtime } from "@/server/realtime/publish";
import { returnStuckRetries } from "@/server/repos/failed-jobs";
import { recordHeartbeat, touchHeartbeat } from "@/server/repos/jobs";
import { ensureNotificationPartitions } from "@/server/repos/notifications";
import { ensureAuditPartitions } from "@/server/repos/partitions";
import { sendDueAnnouncements, sendShopAnnouncement } from "@/server/services/announcements";
import { auditAs } from "@/server/services/audit";
import { sendBroadcast, sendDueBroadcasts } from "@/server/services/broadcast-send";
import { runHappyHourNotices } from "@/server/services/happy-hour-notices";
import { runIntegrityCheck } from "@/server/services/integrity-job";
import { emptyNoticeSweep, type NoticeSweepRun } from "@/server/services/notice-sweep";
import { sendDueOfferNotices, sendShopOfferNotice } from "@/server/services/offer-notices";
import { remindSavedOffers } from "@/server/services/offer-reminders-job";
import { runPlanStates } from "@/server/services/plan-states-job";
import { expirePointRequests, remindPointRequests } from "@/server/services/point-request-jobs";
import { runPointsExpiry } from "@/server/services/points-expiry-job";
import { deliverPrivateOffer } from "@/server/services/private-offers";
import { sendPhoneChangedMail } from "@/server/services/profile";
import { runRetention } from "@/server/services/retention-job";
import { sendQueuedInvite } from "@/server/services/staff-invite-mail";
import {
  createBirthdaySuggestions,
  createWinbackSuggestions,
} from "@/server/services/suggestions-job";
import { runTopSpendersRefresh } from "@/server/services/top-spenders-job";
import {
  runAccountRecoveries,
  sendEmailChangedMail,
  sendRecoveryApprovedNotices,
  sendRecoveryConfirmMail,
  sendRecoveryNoticeMail,
} from "./account-recovery-job";
import {
  sendAdminInviteMail,
  sendAdminOwnerAlert,
  sendAdminOwnerNotice,
  sendAdminTeamNotice,
} from "./admin-team-mail";
import { sendApplicationReceived } from "./application-received";
import { isFinalAttempt } from "./attempts";
import { sendApplicationRejected, sendInvoiceIssued, sendShopActivated } from "./billing-mail";
import { runCustomerExportAttempt, sweepCustomerExports } from "./customer-export-job";
import { runDsarExportJob, sendDsarReadyMail, sweepDsarExports } from "./dsar-export-job";
import { sweepPendingDeletions } from "./erasure-backstop";
import { runCustomerEraseJob, sendDeletionConfirmedMail } from "./erasure-job";
import { runFailedJobAction } from "./failed-job-action";
import { alertLowRating } from "./feedback-alert-job";
import { checkAward } from "./fraud-award-check";
import { sendModerationNotices } from "./moderation-notice";
import { deliverNotificationEmail } from "./notification-email";
import { sendPasskeyChangedEmail } from "./passkey-email";
import { mailPasswordLink } from "./password-link-retry";
import {
  sendAdminPasswordLink,
  sendPasswordChanged,
  sendPasswordChangedAlert,
  sendPasswordChangedNotice,
  sendPasswordResetLink,
  sendPasswordResetRefused,
} from "./password-reset-mail";
import { deliverPush } from "./push-dispatch";
import { HEARTBEAT_NAME, type JobDef, type JOBS, type JobRunAs, type QueueName } from "./registry";
import { sweepOutbox } from "./relay";
import { sweepStaffInvites } from "./staff-invites-sweep";
import {
  sendStaffSecondFactorAlert,
  sendStaffSecondFactorLink,
  sendStaffSecondFactorNotice,
} from "./staff-second-factor-mail";
import type { Job } from "bullmq";
import type { z } from "zod";

/**
 * What a handler gets besides its payload (P0-20, C-30): a tenant job gets the scope of the request that wrote
 * its outbox row (its queries run under RLS); a system job gets none and uses its own systemScope.
 */
export type JobContext<R extends JobRunAs = JobRunAs> = R extends "tenant"
  ? { scope: TenantScope }
  : { scope: null };

/** One handler per registered job. Handlers must be idempotent: a retry may run them again. */
export type Handlers = {
  [Q in QueueName]: {
    [N in keyof (typeof JOBS)[Q]]: (
      payload: (typeof JOBS)[Q][N] extends JobDef<infer S> ? z.output<S> : never,
      job: Job,
      ctx: (typeof JOBS)[Q][N] extends JobDef<z.ZodType, infer R> ? JobContext<R> : never,
    ) => Promise<unknown>;
  };
};

const CLOSING_SCOPE = systemScope("closing notices to one closed shop's own members");
const JOBS_SCOPE = systemScope("scheduled background jobs run without a user");

/**
 * Runs a scheduled sweep and, when it succeeds, records its heartbeat with the run time in ms: the health monitor
 * alerts when a sweep is late or slow (ops/sweeps.ts, ARCHITECTURE §4 runtime alarm). A failed run records
 * nothing (it retries; the dead-letter alert covers it) and stays late until a run succeeds.
 *
 * A run that changed rows is on record (SECURITY §3; security review M2, P1-C close): the sweeps write across
 * shops as `moz_worker`, so one `system.sweep` audit row names the job and its counts (no personal data). Empty
 * runs write none, as the outbox sweep (DECISIONS P0-20).
 */
/** One half of the announcements sweep; a failure of its own (the due read) is reported and counted, not thrown. */
async function settleNoticeSweep(run: () => Promise<NoticeSweepRun>): Promise<NoticeSweepRun> {
  try {
    return await run();
  } catch (err) {
    log().error({ err }, "announcements sweep: due read failed");
    reportUnexpected(err, { where: "announcements-send" });
    return { ...emptyNoticeSweep(), failed: 1 };
  }
}

type Counts = Readonly<Record<string, number | boolean>>;
export type SweepJob = Pick<Job, "attemptsMade" | "opts" | "progress" | "updateProgress">;

/** What earlier attempts of this run did, kept on the job (`updateProgress`) until the run's one audit row. */
function keptCounts(job: SweepJob | undefined): Record<string, number> {
  const p = job?.progress;
  const kept =
    typeof p === "object" ? (p as { sweepCounts?: Record<string, number> }).sweepCounts : undefined;
  return { ...kept };
}

/**
 * `job`: a sweep that can fail part-way passes it, so its retries share one audit row: a failed attempt's counts wait on
 * the job, and the attempt that finishes the run (or the last one) writes them all. If they can't be kept, the
 * attempt writes its own row: twice on record rather than never.
 */
export async function timedSweep<T extends Record<string, number | boolean>>(
  name: SweepName,
  run: () => Promise<T>,
  job?: SweepJob,
): Promise<T> {
  const start = performance.now();
  const { entity, changes, adds = [] }: SweepDef["audit"] = SWEEPS[name].audit;
  const kept = keptCounts(job);
  const withKept = (now: Counts): Counts => ({
    ...now,
    ...Object.fromEntries(adds.map((k) => [k, (kept[k] ?? 0) + Number(now[k] ?? 0)])),
  });
  const auditChanges = async (result: Counts) => {
    if (changes.some((k) => Number(result[k] ?? 0) > 0)) {
      await auditAs(JOBS_SCOPE, {
        action: "system.sweep",
        entity,
        meta: { job: name, ...result },
      });
    }
    // On record: a retry by hand doesn't count it again.
    if (Object.keys(kept).length > 0) await job?.updateProgress({}).catch(() => undefined);
  };
  // A retry may find nothing left to change, so what this run did is logged and reported when its row can't be written.
  const auditOrReport = async (counts: Counts) => {
    try {
      await auditChanges(counts);
    } catch (err) {
      log().error({ err, sweep: name, counts }, "sweep audit row not written");
      reportUnexpected(err, { where: "sweep-audit" });
      throw err;
    }
  };
  let result: T;
  try {
    result = await run();
  } catch (err) {
    // What a failed run did change is on record before it fails.
    const done = err instanceof SweepIncomplete ? withKept(err.counts) : kept;
    const waits =
      job !== undefined &&
      !isFinalAttempt(job, err) &&
      (await job.updateProgress({ sweepCounts: done }).then(
        () => true,
        () => false,
      ));
    // Reported if it can't be written; the job fails with the sweep's own error.
    if (!waits) await auditOrReport({ ...done, incomplete: true }).catch(() => undefined);
    throw err;
  }
  const ms = Math.round(performance.now() - start);
  const beat = async () => {
    await recordHeartbeat(JOBS_SCOPE, sweepHeartbeat(name), ms);
  };
  try {
    await auditOrReport(withKept(result));
  } catch (err) {
    // The sweep itself ran: a failed audit write fails the job, but isn't reported as a late sweep.
    await beat().catch((beatErr: unknown) => {
      log().error({ err: beatErr, sweep: name }, "sweep heartbeat not recorded");
    });
    throw err;
  }
  await beat();
  log().info({ sweep: name, ms, result }, `sweep ${name} done`);
  return result;
}

/** Months of notifications and audit_logs partitions kept ahead (the health monitor alerts below 2). */
export const PARTITION_MONTHS_AHEAD = 3;

const isReviewPlayer = (scope: TenantScope): boolean =>
  scope.kind === "customer" && scope.userId === REVIEW_USER_ID;

export const HANDLERS: Handlers = {
  notifications: {
    publish: (payload) => deliverRealtime(payload),
    "publish-system": (payload) => deliverRealtime(payload),
    // P3-07: consent, quiet hours, the cross-shop cap and the fan-out, at send time.
    push: (payload, _job, { scope }) => deliverPush(payload, scope),
    "push-system": (payload) => deliverPush(payload, null),
    "loyalty-change-notice": (payload, _job, { scope }) => sendLoyaltyChangeNotices(payload, scope),
    "shop-closing": async (payload, _job, { scope }) =>
      (await import("@/server/notifications/shop-closing")).sendShopClosingNotices(
        payload,
        scope,
        CLOSING_SCOPE,
      ),
    announcement: ({ announcementId }, _job, { scope }) => {
      // The shop comes from the owner's scope; the job sends only that shop's announcement.
      if (scope.kind !== "shop") throw new Error("announcement: not a shop team's send");
      return sendShopAnnouncement(JOBS_SCOPE, { announcementId, shopId: scope.shopId });
    },
    broadcast: ({ broadcastId }, _job, { scope }) => {
      // Only an admin owner's "Send now" (re-checked here); the send itself reaches every shop, so it runs as the system.
      if (scope.kind !== "admin" || scope.role !== "owner")
        throw new Error("broadcast: not an admin owner's send");
      return sendBroadcast(JOBS_SCOPE, broadcastId);
    },
    offer_new: ({ offerId }, _job, { scope }) => {
      // As an announcement: the shop comes from the publishing manager's scope.
      if (scope.kind !== "shop") throw new Error("offer_new: not a shop team's publish");
      return sendShopOfferNotice(JOBS_SCOPE, { offerId, shopId: scope.shopId });
    },
    "private-offer": ({ offerId }, _job, { scope }) => {
      // The shop comes from the sender's scope; the job acts only on that shop's stored target.
      if (scope.kind !== "shop") throw new Error("private-offer: not a shop team's send");
      return deliverPrivateOffer(JOBS_SCOPE, { offerId, shopId: scope.shopId });
    },
    "feedback-received": ({ feedbackId }, _job, { scope }) => alertLowRating(scope, feedbackId),
    "account-recovery-approved": ({ recoveryId }, _job, { scope }) =>
      sendRecoveryApprovedNotices(scope, recoveryId),
    "moderation-notice": (payload, _job, { scope }) => sendModerationNotices(scope, payload),
  },
  email: {
    // P2-11 (C-89): the template, and the recipient's link to the shop re-checked before any address is read.
    notification: (payload) => deliverNotificationEmail(payload),
    "notification-system": (payload) => deliverNotificationEmail(payload),
    "staff-invite": ({ inviteId }, _job, { scope }) => {
      if (scope.kind !== "shop" || scope.role !== "owner") {
        throw new Error("email:staff-invite: the job's scope is not a shop owner");
      }
      return sendQueuedInvite(scope, inviteId);
    },
    "application-received": ({ applicationId }) => sendApplicationReceived(applicationId),
    // P2-15: the admin invite / re-enrolment link (fresh token at send) as the owner who queued it; notices by id.
    "admin-invite": async ({ inviteId }, _job, { scope }) => {
      await sendAdminInviteMail(scope, inviteId);
    },
    "admin-team-notice": async (payload) => {
      await sendAdminTeamNotice(payload);
    },
    "admin-owner-notice": (payload) => sendAdminOwnerNotice(payload),
    "admin-owner-alert": async (payload) => {
      await sendAdminOwnerAlert(payload);
    },
    "admin-owner-changed": async ({ change, userId, exceptUserId }) => {
      await sendAdminOwnerAlert({ event: change, exceptUserId, targetUserId: userId });
    },
    // P5-14: a shop member's two-step reset: their link, the shops' other owners, both developers.
    "staff-second-factor-link": async ({ inviteId }, _job, { scope }) => {
      await sendStaffSecondFactorLink(scope, inviteId);
    },
    "staff-second-factor-notice": async (payload) => {
      await sendStaffSecondFactorNotice(payload);
    },
    "staff-second-factor-owner-alert": async ({ exceptUserId }) => {
      await sendAdminOwnerAlert({ event: "staff_second_factor_reset", exceptUserId });
    },
    "staff-second-factor-alert": (payload, _job, { scope }) =>
      sendStaffSecondFactorAlert(scope, payload),
    // P5-14: a forgotten password: the link, or why there is none; then everyone who hears it was changed.
    "password-reset-link": (payload, job) =>
      mailPasswordLink(job, payload.resetId, () => sendPasswordResetLink(payload)),
    "password-reset-admin-link": (payload, job, { scope }) =>
      mailPasswordLink(job, payload.resetId, () => sendAdminPasswordLink(scope, payload)),
    "password-reset-refused": (payload) => sendPasswordResetRefused(payload),
    "password-changed": ({ userId }) => sendPasswordChanged(userId),
    "password-changed-notice": (payload) => sendPasswordChangedNotice(payload),
    "password-changed-owner-notice": ({ ownerId }) =>
      sendAdminOwnerNotice({ event: "password_reset", ownerId }),
    "password-changed-owner-alert": async ({ exceptUserId }) => {
      await sendAdminOwnerAlert({ event: "password_reset", exceptUserId });
    },
    "password-changed-alert": (payload) => sendPasswordChangedAlert(payload),
    // P2-09: the activation mail (fresh invite token) and the rejection mail run as the deciding admin.
    "shop-activated": ({ inviteId }, _job, { scope }) => sendShopActivated(scope, inviteId),
    "application-rejected": ({ applicationId }, _job, { scope }) =>
      sendApplicationRejected(scope, applicationId),
    "invoice-issued": ({ invoiceId }) => sendInvoiceIssued(invoiceId),
    "invoice-issued-intl": ({ invoiceId }) => sendInvoiceIssued(invoiceId),
    "data-export-ready": ({ requestId }) => sendDsarReadyMail(requestId),
    // P2-13: the recovery mails mint their link token when they send; the old address's notice runs as the approver.
    "account-recovery-confirm": ({ recoveryId }, _job, { scope }) =>
      sendRecoveryConfirmMail(scope, recoveryId),
    "account-recovery-notice": ({ recoveryId }, _job, { scope }) =>
      sendRecoveryNoticeMail(scope, recoveryId),
    "account-email-changed": ({ recoveryId, to }) => sendEmailChangedMail(recoveryId, to),
    "account-phone-changed": async (_payload, _job, { scope }) => {
      await sendPhoneChangedMail(scope);
    },
    "deletion-confirmed": ({ requestId }) => sendDeletionConfirmedMail(requestId),
    "staff-lockout": ({ userId, reason }) => sendStaffLockoutEmail(userId, reason),
    "passkey-changed": ({ userId, change }) => sendPasskeyChangedEmail(userId, change),
    "ops-alert": ({ at, ...alert }) => deliverAlertEmail({ ...alert, at: new Date(at) }),
    // P3-12: the weekly owner email (budget class `weekly`: deferred to 09:00 the next day near the cap).
    "weekly-owner": async (payload) => {
      const { sendWeeklyOwnerEmail } = await import("@/server/services/weekly-owner-email-job");
      await sendWeeklyOwnerEmail(JOBS_SCOPE, payload);
    },
  },
  images: {
    // Loaded on first use: sharp and the image thread stay in the worker.
    process: async (payload, _job, { scope }) =>
      (await import("./images-job")).runImageJob(payload, scope),
    "offer-banner": async (payload, _job, { scope }) =>
      (await import("./images-job")).runBannerJob(payload, scope),
    // P4-01: storage copies only (no image thread); state-based, so the producer's scope needs no check.
    "listing-photos": async (payload) =>
      (await import("./images-pipeline")).syncListingPhotos(JOBS_SCOPE, payload),
  },
  pdf: {
    // Loaded on first use: pdfkit stays in the worker (nothing the web imports reaches the renderer).
    receipt: async (payload, _job, { scope }) =>
      (await import("./receipt-pdf-job")).renderReceiptJob(payload, scope),
    kit: async (payload, _job, { scope }) =>
      (await import("./kit-pdf-job")).renderKitJob(payload, scope),
    invoice: async (payload, _job, { scope }) =>
      (await import("./invoice-pdf-job")).renderInvoiceJob(payload, scope),
    "credit-note": async (payload, _job, { scope }) =>
      (await import("./credit-note-pdf-job")).renderCreditNoteJob(payload, scope),
    "invoice-intl": async (payload, _job, { scope }) =>
      (await import("./invoice-pdf-job")).renderInvoiceJob(payload, scope, "invoice-intl"),
    "credit-note-intl": async (payload, _job, { scope }) =>
      (await import("./credit-note-pdf-job")).renderCreditNoteJob(
        payload,
        scope,
        "credit-note-intl",
      ),
    "tag-batch": async (payload, _job, { scope }) =>
      (await import("./tag-batch-job")).renderTagBatchJob(payload, scope),
  },
  "share-cards": {},
  fraud: {
    "award-check": (payload, _job, { scope }) => checkAward(payload, scope),
    "referral-screen": async (payload, _job, { scope }) =>
      (await import("./fraud-referral")).screenReferralJob(payload, scope),
    "referral-flag": async (payload, _job, { scope }) =>
      (await import("./fraud-referral")).flagReferralJob(payload, scope),
    // W7 (C-327): Google Play's review account raises no fraud flag or alert. Here, not in the game's own files.
    "game-flag": async (payload, _job, { scope }) =>
      isReviewPlayer(scope)
        ? { skipped: "review-account" }
        : (await import("./game-flag")).flagGameScoreJob(payload, scope),
    "game-score-check": async (payload, _job, { scope }) =>
      isReviewPlayer(scope)
        ? { skipped: "review-account" }
        : (await import("./fraud-game-score")).checkGameScorePattern(payload, scope),
    "request-distance": async (payload, _job, { scope }) =>
      isReviewPlayer(scope)
        ? { skipped: "review-account" }
        : (await import("./fraud-request-distance")).flagRequestDistance(payload, scope),
    "flag-reverse": async (payload, job, { scope }) =>
      (await import("./fraud-actions")).runFlagAction("reverse", payload, scope, job),
    "flag-staff-suspend": async (payload, job, { scope }) =>
      (await import("./fraud-actions")).runFlagAction("staff-suspend", payload, scope, job),
    "flag-contact": async (payload, job, { scope }) =>
      (await import("./fraud-actions")).runFlagAction("contact", payload, scope, job),
    "game-void": async (payload, job, { scope }) =>
      (await import("./fraud-actions")).runFlagAction("game-void", payload, scope, job),
  },
  scheduled: {
    heartbeat: async () => {
      await touchHeartbeat(JOBS_SCOPE, HEARTBEAT_NAME);
    },
    "outbox-sweep": () => sweepOutbox(),
    "partitions-ensure": async () =>
      (await ensureNotificationPartitions(JOBS_SCOPE, PARTITION_MONTHS_AHEAD)) +
      (await ensureAuditPartitions(JOBS_SCOPE, PARTITION_MONTHS_AHEAD)),
    "requests-expire": () => timedSweep("requests-expire", () => expirePointRequests(JOBS_SCOPE)),
    "fraud-device": () =>
      timedSweep("fraud-device", async () =>
        (await import("./fraud-device-sweep")).sweepDeviceSignals(),
      ),
    "offer-reminders": () => timedSweep("offer-reminders", () => remindSavedOffers(JOBS_SCOPE)),
    "announcements-send": () =>
      timedSweep("announcements-send", async () => {
        // P3-C close M2: offer notices go even when the announcements' due read fails.
        const a = await settleNoticeSweep(() => sendDueAnnouncements(JOBS_SCOPE));
        const o = await settleNoticeSweep(() => sendDueOfferNotices(JOBS_SCOPE));
        // P3-09: happy-hour start notices share the minute (and the shop's cap).
        const h = await settleNoticeSweep(() => runHappyHourNotices(JOBS_SCOPE));
        return {
          sent: a.sent + o.sent + h.sent,
          notSent: a.notSent + o.notSent + h.notSent,
          recipients: a.recipients + o.recipients + h.recipients,
          failed: a.failed + o.failed + h.failed,
        };
      }),
    "broadcasts-send": () => timedSweep("broadcasts-send", () => sendDueBroadcasts(JOBS_SCOPE)),
    "suggestions-birthday": () =>
      timedSweep("suggestions-birthday", () => createBirthdaySuggestions(JOBS_SCOPE)),
    "suggestions-winback": () =>
      timedSweep("suggestions-winback", () => createWinbackSuggestions(JOBS_SCOPE)),
    "weekly-owner-email": async () => {
      const { runWeeklyOwnerEmail } = await import("@/server/services/weekly-owner-email-job");
      return timedSweep("weekly-owner-email", () => runWeeklyOwnerEmail(JOBS_SCOPE));
    },
    "monthly-recap": async () => {
      const { runMonthlyRecap } = await import("@/server/services/monthly-recap-job");
      return timedSweep("monthly-recap", () => runMonthlyRecap(JOBS_SCOPE));
    },
    "requests-remind": () => timedSweep("requests-remind", () => remindPointRequests(JOBS_SCOPE)),
    "points-expiry": () => timedSweep("points-expiry", () => runPointsExpiry(JOBS_SCOPE)),
    "integrity-check": () => timedSweep("integrity-check", () => runIntegrityCheck(JOBS_SCOPE)),
    "shops-archive": async () => {
      const { runShopsArchive } = await import("@/server/services/shop-archive");
      return timedSweep("shops-archive", () => runShopsArchive(JOBS_SCOPE));
    },
    "top-spenders": () => timedSweep("top-spenders", () => runTopSpendersRefresh(JOBS_SCOPE)),
    "customer-exports-sweep": () =>
      timedSweep("customer-exports-sweep", () => sweepCustomerExports(JOBS_SCOPE)),
    "dsar-exports-sweep": () =>
      timedSweep("dsar-exports-sweep", () => sweepDsarExports(JOBS_SCOPE)),
    "deletions-backstop": (_payload, job) =>
      timedSweep("deletions-backstop", () => sweepPendingDeletions(JOBS_SCOPE), job),
    "complaints-due": async () => {
      const { sweepComplaintsDue } = await import("@/server/services/complaints");
      return timedSweep("complaints-due", () => sweepComplaintsDue(JOBS_SCOPE));
    },
    "account-recoveries": () =>
      timedSweep("account-recoveries", () => runAccountRecoveries(JOBS_SCOPE)),
    "staff-invites-sweep": () =>
      timedSweep("staff-invites-sweep", () => sweepStaffInvites(JOBS_SCOPE)),
    "uploads-sweep": () =>
      timedSweep("uploads-sweep", async () =>
        (await import("./images-job")).sweepUploads(JOBS_SCOPE),
      ),
    "plan-states": () => timedSweep("plan-states", () => runPlanStates(JOBS_SCOPE)),
    retention: () => timedSweep("retention", () => runRetention(JOBS_SCOPE)),
    "audit-export": async () => {
      const { runAuditExport } = await import("@/server/services/audit-export-job");
      return timedSweep("audit-export", async () => {
        const r = await runAuditExport(JOBS_SCOPE);
        return { hours: r.hours, rows: r.rows, lagHours: r.lagHours, skipped: Number(r.skipped) };
      });
    },
    "audit-verify": async () => {
      const { verifyAuditExport } = await import("@/server/services/audit-export-job");
      return timedSweep("audit-verify", async () => {
        const r = await verifyAuditExport(JOBS_SCOPE);
        return {
          checked: r.checked,
          retired: r.retired,
          objects: r.objects,
          problems: r.problems.length,
        };
      });
    },
    "plan-state-shop": async ({ shopId }, _job, { scope }) => {
      // Only a renewal queues it (admin owner/finance, recordRenewal); this re-checks the queued scope.
      if (scope.kind !== "admin" || (scope.role !== "owner" && scope.role !== "finance"))
        throw new Error("plan-state-shop: not an admin owner's or finance's renewal");
      await runPlanStates(JOBS_SCOPE, new Date(), { shopId });
    },
    "failed-job-action": (payload, _job, { scope }) => {
      // Only an admin owner may retry or discard (the service checked it; this re-checks the queued scope).
      if (scope.kind !== "admin" || scope.role !== "owner")
        throw new Error("failed-job-action: not an admin owner's request");
      return runFailedJobAction(JOBS_SCOPE, payload);
    },
    "failed-jobs-stuck": () =>
      timedSweep("failed-jobs-stuck", () => returnStuckRetries(JOBS_SCOPE)),
    "provider-usage": () => timedSweep("provider-usage", () => checkProviderUsage(JOBS_SCOPE)),
    "integrity-check-requested": async (_payload, _job, { scope }) => {
      // Only an admin owner may start a run (the action checked it; this re-checks the queued scope).
      if (scope.kind !== "admin" || scope.role !== "owner")
        throw new Error("integrity-check-requested: not an admin owner's request");
      // The same timed sweep as the nightly run: its heartbeat, its runtime alarm and its system.sweep audit row.
      await timedSweep("integrity-check", () => runIntegrityCheck(JOBS_SCOPE));
    },
  },
  exports: {
    "customer-list": (payload, job, { scope }) => runCustomerExportAttempt(payload, scope, job),
    "dsar-export": (payload, _job, { scope }) => runDsarExportJob(payload, scope),
    "customer-erase": (payload, _job, { scope }) => runCustomerEraseJob(payload, scope),
  },
  game: {
    "reward-pay": async (payload, _job, { scope }) =>
      (await import("./game-reward")).payGameRewardJob(payload, scope),
  },
};
