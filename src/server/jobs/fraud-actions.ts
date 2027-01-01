import "server-only";
import { type Job, UnrecoverableError } from "bullmq";
import { z } from "zod";
import {
  FRAUD_PENDING_FINAL,
  type FraudFailableResolution,
  type FraudPendingResolution,
} from "@/lib/fraud/flags";
import { REFERRAL_FLAG_RULES } from "@/lib/referrals";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { REVERSAL_REASONS, type ReversalReason } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { notificationIdFor, notify } from "@/server/notifications/notify";
import { reportUnexpected } from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import {
  findTeamReceipt,
  lockTeamMembership,
  type WorkerShopWriter,
} from "@/server/repos/approvals";
import type { FlagKey } from "@/server/repos/fraud";
import {
  activeOwnersForWorker,
  adminSeesFlag,
  deactivateTeamRow,
  finishFlagAction,
  liveMonitorRole,
  lockFlagForWorker,
  lockGameSessionForWorker,
  lockTeamRowForWorker,
  type MonitorFlag,
  receiptNumberForWorker,
  requestedReversalReason,
  voidGameSession,
} from "@/server/repos/fraud-monitor";
import { noticesWrittenAt } from "@/server/repos/notifications";
import { referralQualifiedBy } from "@/server/repos/referrals";
import { reverseAwardCore } from "@/server/services/approvals";
import { audit } from "@/server/services/audit";
import { voidSessionBonus } from "@/server/services/fraud-void";
import { isFinalAttempt } from "./attempts";
import { alertFlags, recordFlags } from "./fraud-flags";
import { errorSummary } from "./redact";

/**
 * The fraud monitor's worker side (P4-08 plan §4; design check M7, M8, S6; C-307). A job carries `{ flagId }` only
 * and was written by the admin who asked (tenant job: the admin's scope comes back from the outbox row). The worker:
 *  1. re-checks that admin under their own scope: still the admin owner or support, and the flag visible to them;
 *  2. as moz_worker, locks the flag and acts only while it still waits for this action (a replay finds it finished:
 *     nothing moves); every target comes from the flag row and is fitted again;
 *  3. finishes it (`reversed`, `staff_suspended`, `session_voided`) with an audit row naming the admin.
 * A failure on the job's last attempt (dead letter) moves the flag to `action_failed`, which the monitor shows with a
 * Retry for the admin owner or support. "Contact shop" has no pending state: its notice is idempotent instead, and it
 * fails only while no owner has that notice.
 */

const WORK = systemScope("worker: carry out an admin's action on a fraud flag");

export type FlagActionKind = "reverse" | "staff-suspend" | "contact" | "game-void";

/** The state each action waits in, which is also what `action_failed` remembers for its retry. */
const WAITING: Record<FlagActionKind, FraudFailableResolution> = {
  reverse: "reversal_requested",
  "staff-suspend": "staff_suspension_requested",
  "game-void": "void_requested",
  contact: "shop_contacted",
};

export type FlagActionResult =
  | { skipped: "not-pending" | "already-sent" }
  | { outcome: "reversed"; alreadyReversed: boolean }
  | { outcome: "staff_suspended"; alreadyInactive: boolean }
  | { outcome: "session_voided"; alreadyVoided: boolean }
  | { outcome: "shop_contacted"; recipients: number };

const sessionIdSchema = z.uuid();
const reasonSchema = z.enum(REVERSAL_REASONS);

/** Runs one admin action job; on its last attempt a failure marks the flag `action_failed` before it rethrows. */
export async function runFlagAction(
  kind: FlagActionKind,
  payload: { flagId: string },
  scope: TenantScope,
  job: Pick<Job, "attemptsMade" | "opts">,
): Promise<FlagActionResult> {
  try {
    return await act(kind, payload.flagId, scope);
  } catch (err) {
    if (isFinalAttempt(job, err)) await markFailed(WAITING[kind], payload.flagId, err);
    throw err;
  }
}

async function act(
  kind: FlagActionKind,
  flagId: string,
  scope: TenantScope,
): Promise<FlagActionResult> {
  if (scope.kind !== "admin") throw new UnrecoverableError("a fraud flag action is an admin's");
  const role = await liveMonitorRole(scope);
  if (role !== "owner" && role !== "support")
    throw new UnrecoverableError("the asking admin no longer acts on fraud flags");
  if (!(await adminSeesFlag(scope, flagId)))
    throw new UnrecoverableError("the flag isn't visible to the asking admin");
  const adminId = scope.userId;
  const raised: FlagKey[] = [];
  const result = await transaction(WORK, async (tx) => {
    const flag = await lockFlagForWorker(WORK, flagId, tx);
    if (!flag) throw new UnrecoverableError("the flag is gone");
    switch (kind) {
      case "reverse":
        return reverse(tx, flag, adminId, raised);
      case "staff-suspend":
        return suspendStaff(tx, flag, adminId);
      case "game-void":
        return voidSession(tx, flag, adminId);
      case "contact":
        return contactShop(tx, flag);
    }
  });
  // C-101: a referral flag raised by the reversal alerts like any new flag (best effort here: the reversal is done).
  if (raised.length > 0) {
    await alertFlags(WORK, raised).catch((err: unknown) => {
      log().warn(
        { err, flagId },
        "fraud.flag alert for a monitor reversal's referral flag not sent",
      );
    });
  }
  return result;
}

/** The worker's outcome audit row (the admin who asked, in meta). */
async function done(
  tx: Transaction,
  flag: MonitorFlag,
  resolution: string,
  meta: Record<string, string | boolean>,
): Promise<void> {
  await audit(tx, {
    actor: WORK,
    action: "fraud_flag.action_done",
    entity: "fraud_flag",
    entityId: flag.id,
    meta: { rule: flag.rule, resolution, ...meta },
  });
}

async function finish(
  tx: Transaction,
  flag: MonitorFlag,
  from: FraudPendingResolution,
): Promise<void> {
  if (!(await finishFlagAction(WORK, flag.id, from, FRAUD_PENDING_FINAL[from], tx))) {
    throw new Error("the flag left its pending state under the worker's lock");
  }
}

/** The shop's reversal core, as the worker for the admin (moz_worker; the admin is the ledger row's author). */
async function reverse(
  tx: Transaction,
  flag: MonitorFlag,
  adminId: string,
  raised: FlagKey[],
): Promise<FlagActionResult> {
  if (flag.resolution !== "reversal_requested") return { skipped: "not-pending" };
  if (flag.entity !== "receipt" || flag.shopId === null)
    throw new UnrecoverableError("not a receipt flag");
  const writer: WorkerShopWriter = {
    kind: "worker",
    scope: WORK,
    shopId: flag.shopId,
    userId: adminId,
  };
  const receipt = await findTeamReceipt(writer, flag.entityId, tx);
  if (!receipt) throw new UnrecoverableError("the flagged receipt is gone");
  const membership = await lockTeamMembership(writer, receipt.membershipId, tx);
  if (!membership) throw new UnrecoverableError("the receipt's membership is gone");
  const parsedReason = reasonSchema.safeParse(await requestedReversalReason(WORK, flag.id, tx));
  const reason: ReversalReason = parsedReason.success ? parsedReason.data : "other";
  let alreadyReversed = false;
  try {
    await reverseAwardCore(
      {
        writer,
        receipt,
        membership,
        reason,
        auditMeta: { adminId, flagId: flag.id },
        flagReferral: async () => {
          const referralId = await referralQualifiedBy(writer, receipt.id, tx);
          if (!referralId) return false;
          const created = await recordFlags(
            WORK,
            [
              {
                rule: REFERRAL_FLAG_RULES.reversed,
                entity: "referral",
                entityId: referralId,
                details: { shopId: writer.shopId, referralId, receiptId: receipt.id },
              },
            ],
            {
              audit: (f) => ({
                action: "fraud_flag.raise_referral",
                entity: f.entity,
                entityId: f.entityId,
                meta: { rule: f.rule, shopId: writer.shopId },
              }),
            },
            tx,
          );
          raised.push(...created);
          return true;
        },
      },
      tx,
    );
  } catch (err) {
    // The shop reversed it first (or nothing is left to take back): no second row, the outcome stands.
    if (!(isAppError(err) && err.code === "CONFLICT")) throw err;
    alreadyReversed = true;
  }
  await finish(tx, flag, "reversal_requested");
  await done(tx, flag, "reversed", { adminId, ...(alreadyReversed ? { alreadyReversed } : {}) });
  return { outcome: "reversed", alreadyReversed };
}

/**
 * Deactivates the flag's member at the flag's shop (never an owner). 0006's trigger ends their sessions in this
 * transaction and roles are read fresh on every request, so their next approval is refused at once (S6). The shop's
 * owners are told.
 */
async function suspendStaff(
  tx: Transaction,
  flag: MonitorFlag,
  adminId: string,
): Promise<FlagActionResult> {
  if (flag.resolution !== "staff_suspension_requested") return { skipped: "not-pending" };
  const { shopId, staffUserId } = flag;
  if (shopId === null || staffUserId === null) throw new UnrecoverableError("no member named");
  const row = await lockTeamRowForWorker(WORK, shopId, staffUserId, tx);
  if (!row) throw new UnrecoverableError("not on the flag's shop's team");
  if (row.role === "owner") throw new UnrecoverableError("an owner is suspended with the shop");
  const alreadyInactive = !row.active;
  if (row.active) {
    await deactivateTeamRow(WORK, row.id, tx);
    await audit(tx, {
      actor: WORK,
      action: "staff.deactivated",
      entity: "shop_staff",
      entityId: row.id,
      meta: { role: row.role, adminId, flagId: flag.id },
    });
  }
  const owners = await activeOwnersForWorker(WORK, shopId, tx);
  await notify(WORK, tx, owners, {
    type: "fraud_staff_suspended",
    shopId,
    payload: { shopId },
    dedupe: { key: `fraud-staff:${flag.id}`, createdAt: flag.closedAt ?? flag.createdAt },
  });
  await finish(tx, flag, "staff_suspension_requested");
  await done(tx, flag, "staff_suspended", {
    adminId,
    ...(alreadyInactive ? { alreadyInactive } : {}),
  });
  return { outcome: "staff_suspended", alreadyInactive };
}

/** C-307: off the board, the best recomputed (definer); the bonus through `voidSessionBonus` (H3: kept). */
async function voidSession(
  tx: Transaction,
  flag: MonitorFlag,
  adminId: string,
): Promise<FlagActionResult> {
  if (flag.resolution !== "void_requested") return { skipped: "not-pending" };
  const parsed = sessionIdSchema.safeParse(flag.details["sessionId"]);
  if (!parsed.success || flag.subjectUserId === null)
    throw new UnrecoverableError("no game session named");
  const session = await lockGameSessionForWorker(WORK, parsed.data, tx);
  if (session?.userId !== flag.subjectUserId)
    throw new UnrecoverableError("not a session of the flag's player");
  const alreadyVoided = session.status === "voided";
  if (!alreadyVoided) {
    if (!(await voidGameSession(WORK, session.id, tx)))
      throw new UnrecoverableError("the session isn't scored");
    await voidSessionBonus(tx, { id: session.id, userId: session.userId });
  }
  await finish(tx, flag, "void_requested");
  await done(tx, flag, "session_voided", { adminId, ...(alreadyVoided ? { alreadyVoided } : {}) });
  return { outcome: "session_voided", alreadyVoided };
}

/** The contact notice's identity: the flag and its closing time, which a retry never changes (so one notice per flag). */
const contactDedupe = (flag: MonitorFlag): { key: string; createdAt: Date } => ({
  key: `fraud-contact:${flag.id}`,
  createdAt: flag.closedAt ?? flag.createdAt,
});

/** Whether the shop already has this flag's notice (whoever owned the shop when it was written). */
async function contactSent(tx: Transaction, flag: MonitorFlag): Promise<boolean> {
  if (flag.shopId === null) return false;
  const { key, createdAt } = contactDedupe(flag);
  const rows = await noticesWrittenAt(WORK, tx, {
    type: "fraud_review",
    shopId: flag.shopId,
    createdAt,
  });
  return rows.some((r) => r.id === notificationIdFor(key, r.userId));
}

/**
 * The admin's message to the shop's active owners (M10): in the inbox only (the push body is generic), once per flag
 * (dedupe on the flag id and its closing time). Only the receipt number and the message reach the shop.
 */
async function contactShop(tx: Transaction, flag: MonitorFlag): Promise<FlagActionResult> {
  if (
    flag.resolution !== "shop_contacted" ||
    flag.contactMessage === null ||
    flag.shopId === null
  ) {
    return { skipped: "not-pending" };
  }
  if (await contactSent(tx, flag)) return { skipped: "already-sent" };
  const receiptNumber =
    flag.entity === "receipt" ? await receiptNumberForWorker(WORK, flag.entityId, tx) : null;
  const owners = await activeOwnersForWorker(WORK, flag.shopId, tx);
  // Nobody to write to (a notice to no one succeeds silently): the flag shows the failure, and Retry once there is one.
  if (owners.length === 0) throw new UnrecoverableError("the shop has no active owner");
  await notify(WORK, tx, owners, {
    type: "fraud_review",
    shopId: flag.shopId,
    payload: { shopId: flag.shopId, receiptNumber, message: flag.contactMessage },
    dedupe: contactDedupe(flag),
  });
  return { outcome: "shop_contacted", recipients: owners.length };
}

/**
 * Dead letter (M8): a pending action that can't be carried out shows as `action_failed` (retryable). When even that
 * can't be written, the flag stays "in progress" with nothing to press on it, so the developers are told (P4-08 L5); the
 * job's own error is still the one the queue keeps, and Retry of that dead letter on the System page runs the action
 * again (RUNBOOK §38). A message the shop already has is not a failure, whatever a later run of its job says.
 */
async function markFailed(
  waiting: FraudFailableResolution,
  flagId: string,
  cause: unknown,
): Promise<void> {
  try {
    await transaction(WORK, async (tx) => {
      if (waiting === "shop_contacted") {
        const flag = await lockFlagForWorker(WORK, flagId, tx);
        if (!flag || (await contactSent(tx, flag))) return;
      }
      if (!(await finishFlagAction(WORK, flagId, waiting, "action_failed", tx))) return;
      await audit(tx, {
        actor: WORK,
        action: "fraud_flag.action_failed",
        entity: "fraud_flag",
        entityId: flagId,
        meta: { resolution: waiting },
      });
    });
  } catch (err) {
    // A plain string field passes no scrubber of the logger's, and a failed query quotes the message and the owners' ids.
    log().error(
      { err, cause: errorSummary(cause), flagId },
      "fraud flag action_failed not recorded",
    );
    reportUnexpected(err, { where: "fraud flag action_failed" });
  }
}
