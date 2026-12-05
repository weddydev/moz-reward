import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { AuditAction } from "@/lib/audit-catalog";
import {
  maskEmail,
  RECOVERY_CANCEL_PATH,
  RECOVERY_CONFIRM_MS,
  RECOVERY_CONFIRM_PATH,
} from "@/lib/customer-admin";
import { systemScope, type SystemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { writeOutbox } from "@/server/jobs/outbox";
import { notify } from "@/server/notifications/notify";
import { transaction, withScope } from "@/server/repos/_base";
import {
  activeAdminOwners,
  clearOldEmail,
  clearStaleOldEmails,
  completeRecovery,
  dueRecoveries,
  expireUnconfirmedRecoveries,
  markRecoveryNoticeSent,
  readLoginEmail,
  readRecoveryForJob,
  setCancelTokenHash,
  setConfirmTokenHash,
} from "@/server/repos/account-recoveries";
import { opsAlert } from "@/server/security/alert";
import { audit } from "@/server/services/audit";

/**
 * Account recovery jobs (P2-13 step D, PRODUCT §16; plan §4). The mails mint their link token when they really go
 * (a deferred or retried mail replaces the earlier hash, so only the newest link works); the token travels only in
 * the URL fragment, which no server or log sees. `scheduled:account-recoveries` completes approved requests past
 * their 72 h hold through the definer `account_recovery_complete` (0073), which re-checks who can be recovered and
 * the new address in the same transaction; each completion, failure and expiry is audited.
 */

const JOB_SCOPE = systemScope("worker: account recovery (one request, from its row)");
const DAY_MS = 24 * 3_600_000;
/** A completed request keeps the old address for its notice at most this long. */
export const OLD_EMAIL_KEEP_MS = 7 * DAY_MS;
const BATCH = 50;

const sha256Hex = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** A link to a public recovery page with `<id>.<token>` in the fragment. */
function linkWithToken(path: string, recoveryId: string, mint: (hash: string) => Promise<boolean>) {
  return async (): Promise<string> => {
    const token = randomBytes(32).toString("base64url");
    if (!(await mint(sha256Hex(token)))) {
      throw new Error("account recovery: the request no longer takes this link");
    }
    const url = new URL(path, env().APP_URL);
    url.hash = `${recoveryId}.${token}`;
    return url.toString();
  };
}

/** Only an admin owner or support's action queues the recovery jobs; anything else is refused before any read. */
function assertRecoveryAdmin(scope: TenantScope, job: string): void {
  if (scope.kind !== "admin" || (scope.role !== "owner" && scope.role !== "support")) {
    throw new Error(`${job}: the job's scope is not an admin owner or support`);
  }
}

/**
 * `email:account-recovery-confirm`: the confirm link to the NEW address of an open, unconfirmed request whose 72 h
 * link window hasn't passed. Nothing is sent otherwise.
 */
export async function sendRecoveryConfirmMail(
  scope: TenantScope,
  recoveryId: string,
  now: Date = new Date(),
): Promise<{ sent: boolean }> {
  assertRecoveryAdmin(scope, "email:account-recovery-confirm");
  const row = await readRecoveryForJob(JOB_SCOPE, recoveryId);
  if (row?.status !== "open" || row.newEmailConfirmedAt || !row.newEmail) return { sent: false };
  if (row.openedBy !== scope.userId)
    throw new Error("email:account-recovery-confirm: not the opener");
  const expiresAt = new Date(row.openedAt.getTime() + RECOVERY_CONFIRM_MS);
  if (expiresAt <= now) return { sent: false };
  const openedAfter = new Date(now.getTime() - RECOVERY_CONFIRM_MS);
  const url = linkWithToken(RECOVERY_CONFIRM_PATH, recoveryId, (hash) =>
    setConfirmTokenHash(JOB_SCOPE, recoveryId, hash, openedAfter),
  );
  const outcome = await sendTemplateFromJob("account-recovery-confirm", row.newEmail, async () => ({
    url: await url(),
    expiresAt,
  }));
  return { sent: outcome.status === "sent" };
}

/**
 * `email:account-recovery-notice`: the notice with the cancel link to the account's CURRENT (old) address, while
 * the request is approved and the account not erased. A sent notice is stamped on the row (`notice_sent_at`); one
 * that never goes (failed, dead-lettered) fails the request at the hold's end as `notice_unsent` (0075).
 */
export async function sendRecoveryNoticeMail(
  scope: TenantScope,
  recoveryId: string,
): Promise<{ sent: boolean }> {
  assertRecoveryAdmin(scope, "email:account-recovery-notice");
  const row = await readRecoveryForJob(JOB_SCOPE, recoveryId);
  if (row?.status !== "approved" || !row.holdUntil) return { sent: false };
  if (row.approvedBy !== scope.userId)
    throw new Error("email:account-recovery-notice: not the approver");
  const to = await readLoginEmail(JOB_SCOPE, row.userId);
  if (!to) return { sent: false };
  const changesAt = row.holdUntil;
  const cancelUrl = linkWithToken(RECOVERY_CANCEL_PATH, recoveryId, (hash) =>
    setCancelTokenHash(JOB_SCOPE, recoveryId, hash),
  );
  const outcome = await sendTemplateFromJob("account-recovery-notice", to, async () => ({
    cancelUrl: await cancelUrl(),
    changesAt,
  }));
  if (outcome.status !== "sent") return { sent: false };
  // Completion waits for this stamp (and 72 h after it): an address never moves without the old one told.
  await markRecoveryNoticeSent(JOB_SCOPE, recoveryId);
  return { sent: true };
}

/**
 * `notifications:account-recovery-approved`: the customer's in-app notice (Cancel in Me) and every active admin
 * owner's alert, once each (deduped by request). Written as the system: an admin never writes a customer's notice.
 */
export async function sendRecoveryApprovedNotices(
  scope: TenantScope,
  recoveryId: string,
): Promise<{ notified: number }> {
  assertRecoveryAdmin(scope, "notifications:account-recovery-approved");
  const row = await readRecoveryForJob(JOB_SCOPE, recoveryId);
  if (row?.status !== "approved" || !row.holdUntil || !row.approvedAt) return { notified: 0 };
  if (row.approvedBy !== scope.userId)
    throw new Error("notifications:account-recovery-approved: not the approver");
  const owners = await activeAdminOwners(JOB_SCOPE);
  const at = row.approvedAt;
  const changesAt = row.holdUntil.toISOString();
  return transaction(JOB_SCOPE, async (tx) => {
    const customer = await notify(JOB_SCOPE, tx, [row.userId], {
      type: "account_recovery_pending",
      payload: { recoveryId, changesAt },
      dedupe: { key: `recovery-approved:${recoveryId}`, createdAt: at },
    });
    const admins = await notify(JOB_SCOPE, tx, owners, {
      type: "account_recovery_alert",
      payload: { recoveryId, event: "approved" },
      dedupe: { key: `recovery-alert:approved:${recoveryId}`, createdAt: at },
    });
    return { notified: customer.length + admins.length };
  });
}

/**
 * `email:account-email-changed`: to the old address (kept on the completed row until this mail went, then
 * forgotten) with the new one masked, or to the account's new login address.
 */
export async function sendEmailChangedMail(
  recoveryId: string,
  to: "old" | "new",
): Promise<{ sent: boolean }> {
  const row = await readRecoveryForJob(JOB_SCOPE, recoveryId);
  if (row?.status !== "completed") return { sent: false };
  const current = await readLoginEmail(JOB_SCOPE, row.userId);
  if (to === "old") {
    if (!row.oldEmail) return { sent: false };
    const outcome = await sendTemplateFromJob("account-email-changed", row.oldEmail, {
      to: "old",
      newEmailMasked: row.newEmailMasked,
    });
    await clearOldEmail(JOB_SCOPE, recoveryId);
    return { sent: outcome.status === "sent" };
  }
  if (!current) return { sent: false };
  const outcome = await sendTemplateFromJob("account-email-changed", current, {
    to: "new",
    newEmailMasked: maskEmail(current),
  });
  return { sent: outcome.status === "sent" };
}

async function auditSystem(
  tx: Parameters<typeof audit>[0],
  scope: SystemScope,
  entry: { action: AuditAction; userId: string; meta: Record<string, unknown> },
): Promise<void> {
  await audit(tx, {
    actor: scope,
    action: entry.action,
    entity: "user",
    entityId: entry.userId,
    meta: entry.meta,
  });
}

export type RecoveryRunResult = {
  completed: number;
  failed: number;
  expired: number;
  forgotten: number;
};

/**
 * `scheduled:account-recoveries` (every 15 minutes): open requests whose new address wasn't confirmed within its
 * link's 72 h are cancelled (source `system`); approved requests past their hold are completed one transaction
 * each; old addresses kept past 7 days are forgotten.
 */
export async function runAccountRecoveries(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<RecoveryRunResult> {
  const result: RecoveryRunResult = { completed: 0, failed: 0, expired: 0, forgotten: 0 };

  const expired = await expireUnconfirmedRecoveries(
    scope,
    new Date(now.getTime() - RECOVERY_CONFIRM_MS),
  );
  for (const recoveryId of expired) {
    const row = await readRecoveryForJob(scope, recoveryId);
    if (!row) continue;
    await withScope(scope, (q) =>
      auditSystem(q, scope, {
        action: "customer.recovery_cancel",
        userId: row.userId,
        meta: { recoveryId, source: "system", reason: "unconfirmed" },
      }),
    );
  }
  result.expired = expired.length;

  for (;;) {
    const due = await dueRecoveries(scope, now, BATCH);
    let progressed = false;
    for (const recoveryId of due) {
      const done = await transaction(scope, async (tx) => {
        const c = await completeRecovery(scope, tx, recoveryId);
        if (c.outcome === "skipped") return c;
        const owners = await activeAdminOwners(scope);
        await notify(scope, tx, owners, {
          type: "account_recovery_alert",
          payload: { recoveryId, event: c.outcome },
          dedupe: { key: `recovery-alert:${c.outcome}:${recoveryId}`, createdAt: now },
        });
        if (c.outcome === "completed") {
          await writeOutbox(scope, tx, "email", "account-email-changed", { recoveryId, to: "old" });
          await writeOutbox(scope, tx, "email", "account-email-changed", { recoveryId, to: "new" });
          await auditSystem(tx, scope, {
            action: "customer.recovery_complete",
            userId: c.userId,
            meta: { recoveryId },
          });
        } else {
          await auditSystem(tx, scope, {
            action: "customer.recovery_failed",
            userId: c.userId,
            meta: { recoveryId, failure: c.failure },
          });
        }
        return c;
      });
      if (done.outcome !== "skipped") progressed = true;
      if (done.outcome === "completed") result.completed += 1;
      if (done.outcome === "failed") {
        result.failed += 1;
        opsAlert("recovery.failed", { recoveryId, failure: done.failure });
      }
    }
    // A full batch the database still holds (its clock behind ours) would come back unchanged: stop there.
    if (due.length < BATCH || !progressed) break;
  }

  result.forgotten = await clearStaleOldEmails(scope, new Date(now.getTime() - OLD_EMAIL_KEEP_MS));
  return result;
}
