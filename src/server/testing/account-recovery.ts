import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  RECOVERY_CANCEL_PATH,
  RECOVERY_CONFIRM_MS,
  RECOVERY_CONFIRM_PATH,
} from "@/lib/customer-admin";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db, type Transaction } from "@/server/db/client";
import {
  accountRecoveries,
  adminMembers,
  customerProfiles,
  notifications,
  outbox,
  users,
} from "@/server/db/schema";
import { sendTemplate } from "@/server/emails/send";
import { env } from "@/server/env";
import { notificationIdFor } from "@/server/notifications/notify";
import { NOTIFICATION_TYPES } from "@/server/notifications/types";

/** The customer's member ID (the test API's customer session returns it: what they read out to support). */
export async function customerMemberId(userId: string): Promise<string | null> {
  const [row] = await db()
    .select({ memberId: customerProfiles.memberId })
    .from(customerProfiles)
    .where(eq(customerProfiles.userId, userId))
    .limit(1);
  return row?.memberId ?? null;
}

const RECOVERY_JOBS = [
  "account-recovery-confirm",
  "account-recovery-notice",
  "account-recovery-approved",
] as const;
type RecoveryJob = (typeof RECOVERY_JOBS)[number];

const sha256Hex = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** A public recovery page's link with `<id>.<token>` in the fragment, as the job builds it. */
function linkFor(path: string, recoveryId: string, token: string): string {
  const url = new URL(path, env().APP_URL);
  url.hash = `${recoveryId}.${token}`;
  return url.toString();
}

/**
 * Runs `fn` as the worker's database role: the owner connection (a superuser on local and CI Postgres) switches to
 * `moz_worker` for one transaction, so the job's writes meet the worker's own grants and guards (0073/0075: only the
 * worker stamps `notice_sent_at`).
 */
function asWorker<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE moz_worker`);
    return fn(tx);
  });
}

/**
 * The job's own steps for one outbox row (src/server/jobs/account-recovery-job.ts), as `moz_worker` on the owner
 * connection: the web process has no system pool (P0-20), so the job functions can't run here.
 * Same checks (status, opener/approver, the 72 h link window), same token handling (a fresh token whose hash replaces
 * the earlier one), same templates and props, the same notice stamp and the same deduped notification ids. The
 * realtime hint is left out (E2E pages read on load). The jobs themselves: tests/integration/account-recovery.test.ts.
 */
async function runOne(job: RecoveryJob, recoveryId: string, actorId: string): Promise<boolean> {
  const [row] = await asWorker((tx) =>
    tx.select().from(accountRecoveries).where(eq(accountRecoveries.id, recoveryId)).limit(1),
  );
  if (!row) return false;
  const now = new Date();
  if (job === "account-recovery-confirm") {
    if (row.status !== "open" || row.newEmailConfirmedAt || !row.newEmail) return false;
    if (row.openedBy !== actorId) throw new Error("account-recovery-confirm: not the opener");
    const expiresAt = new Date(row.openedAt.getTime() + RECOVERY_CONFIRM_MS);
    if (expiresAt <= now) return false;
    const token = randomBytes(32).toString("base64url");
    const set = await asWorker((tx) =>
      tx
        .update(accountRecoveries)
        .set({ confirmTokenHash: sha256Hex(token) })
        .where(
          and(
            eq(accountRecoveries.id, recoveryId),
            eq(accountRecoveries.status, "open"),
            isNull(accountRecoveries.newEmailConfirmedAt),
            gt(accountRecoveries.openedAt, new Date(now.getTime() - RECOVERY_CONFIRM_MS)),
          ),
        )
        .returning({ id: accountRecoveries.id }),
    );
    if (set.length === 0) return false;
    await sendTemplate("account-recovery-confirm", row.newEmail, {
      url: linkFor(RECOVERY_CONFIRM_PATH, recoveryId, token),
      expiresAt,
    });
    return true;
  }
  if (row.status !== "approved" || !row.holdUntil || !row.approvedAt) return false;
  if (row.approvedBy !== actorId) throw new Error(`${job}: not the approver`);
  if (job === "account-recovery-notice") {
    const [user] = await asWorker((tx) =>
      tx
        .select({ email: users.email })
        .from(users)
        .where(and(eq(users.id, row.userId), isNull(users.erasedAt)))
        .limit(1),
    );
    if (!user) return false;
    const token = randomBytes(32).toString("base64url");
    await asWorker((tx) =>
      tx
        .update(accountRecoveries)
        .set({ cancelTokenHash: sha256Hex(token) })
        .where(and(eq(accountRecoveries.id, recoveryId), eq(accountRecoveries.status, "approved"))),
    );
    const outcome = await sendTemplate("account-recovery-notice", user.email, {
      cancelUrl: linkFor(RECOVERY_CANCEL_PATH, recoveryId, token),
      changesAt: row.holdUntil,
    });
    if (outcome.status !== "sent") return false;
    await asWorker((tx) =>
      tx
        .update(accountRecoveries)
        .set({ noticeSentAt: sql`now()` })
        .where(and(eq(accountRecoveries.id, recoveryId), eq(accountRecoveries.status, "approved"))),
    );
    return true;
  }
  // account-recovery-approved: the customer's notice and every active admin owner's alert, deduped by request.
  const owners = await asWorker((tx) =>
    tx
      .select({ userId: adminMembers.userId })
      .from(adminMembers)
      .where(and(eq(adminMembers.role, "owner"), eq(adminMembers.active, true)))
      .limit(100),
  );
  const notice = (
    type: "account_recovery_pending" | "account_recovery_alert",
    userId: string,
    key: string,
    payload: Record<string, unknown>,
  ) => ({
    id: notificationIdFor(key, userId),
    userId,
    shopId: null,
    type,
    category: NOTIFICATION_TYPES[type].category,
    payload: NOTIFICATION_TYPES[type].payload.parse(payload) as Record<string, unknown>,
    createdAt: row.approvedAt ?? now,
  });
  const changesAt = row.holdUntil.toISOString();
  await asWorker((tx) =>
    tx
      .insert(notifications)
      .values([
        notice("account_recovery_pending", row.userId, `recovery-approved:${recoveryId}`, {
          recoveryId,
          changesAt,
        }),
        ...owners.map((o) =>
          notice("account_recovery_alert", o.userId, `recovery-alert:approved:${recoveryId}`, {
            recoveryId,
            event: "approved",
          }),
        ),
      ])
      .onConflictDoNothing(),
  );
  return true;
}

/**
 * Test-only (APP_ENV=test): the worker's `email:account-recovery-confirm`, `email:account-recovery-notice` and
 * `notifications:account-recovery-approved` for the customer's recoveries (P2-13 step G3b; E2E runs no worker). Each
 * undispatched outbox row of those jobs whose request belongs to the customer runs under the admin that queued it
 * (`tenantScopeFromOutbox`, refused unless an admin owner or support, as the job is), then is marked done. Returns
 * the jobs that did something, in order.
 */
export async function runAccountRecoveryJobs(userId: string): Promise<string[]> {
  const mine = (
    await db()
      .select({ id: accountRecoveries.id })
      .from(accountRecoveries)
      .where(eq(accountRecoveries.userId, userId))
  ).map((r) => r.id);
  if (mine.length === 0) return [];
  const rows = await db()
    .select()
    .from(outbox)
    .where(
      and(
        inArray(outbox.queue, ["email", "notifications"]),
        inArray(outbox.jobName, [...RECOVERY_JOBS]),
        isNull(outbox.dispatchedAt),
      ),
    )
    .orderBy(asc(outbox.createdAt), asc(outbox.id));
  const ran: string[] = [];
  for (const row of rows) {
    const recoveryId = (row.payload as { data: { recoveryId?: string } }).data.recoveryId ?? "";
    if (!mine.includes(recoveryId)) continue;
    const scope = tenantScopeFromOutbox(row);
    if (scope?.kind !== "admin" || (scope.role !== "owner" && scope.role !== "support")) {
      throw new Error(`runAccountRecoveryJobs: outbox row ${row.id} was not queued by an admin`);
    }
    const did = await runOne(row.jobName as RecoveryJob, recoveryId, scope.userId);
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, row.id));
    if (did) ran.push(`${row.queue}:${row.jobName}`);
  }
  return ran;
}
