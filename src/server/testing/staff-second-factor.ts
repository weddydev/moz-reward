import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, staffInvites } from "@/server/db/schema";
import { env } from "@/server/env";
import { sendStaffSecondFactorLink } from "@/server/jobs/staff-second-factor-mail";
import { limiterRedis } from "@/server/security/rate-limit";
import { STAFF_RESET_LIMIT_KEYS } from "@/server/services/staff-second-factor";

/**
 * Test-only (APP_ENV=test): the worker's `email:staff-second-factor-link` for one shop member's two-step resets (P5-14;
 * E2E runs no worker), as `runAdminInviteMail` does for admin invites: the job's own function under the admin owner who
 * queued it (a fresh token, the mail, the audit row), then the outbox row is marked done. Returns how many mails went
 * out. The job itself: tests/integration/staff-second-factor-reset.test.ts.
 */
export async function runStaffResetMail(email: string): Promise<number> {
  const rows = await db()
    .select({ row: outbox, inviteId: staffInvites.id })
    .from(outbox)
    .innerJoin(staffInvites, sql`${staffInvites.id}::text = ${outbox.payload}->'data'->>'inviteId'`)
    .where(
      and(
        eq(outbox.queue, "email"),
        eq(outbox.jobName, "staff-second-factor-link"),
        isNull(outbox.dispatchedAt),
        eq(staffInvites.email, email.trim().toLowerCase()),
      ),
    )
    .orderBy(asc(outbox.createdAt), asc(outbox.id));
  let sent = 0;
  for (const { row, inviteId } of rows) {
    const scope = tenantScopeFromOutbox(row);
    if (!scope) throw new Error(`runStaffResetMail: no scope on outbox row ${row.id}`);
    if ((await sendStaffSecondFactorLink(scope, inviteId)) === "sent") sent += 1;
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, row.id));
  }
  return sent;
}

/**
 * Test-only: makes room under the platform's 20 resets in 24 h (rule 7), which every spec and repeat run on one database
 * shares. The Redis count is cleared; in the database (the definer counts there too) this person's resets, and any left
 * by a run that was cut short, become two days old. The limits themselves: tests/integration/staff-second-factor*.
 */
export async function forgetStaffResets(email: string): Promise<void> {
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`
      UPDATE staff_invites SET created_at = created_at - interval '2 days', expires_at = expires_at - interval '2 days'
       WHERE kind = 'reenrol' AND created_at > now() - interval '1 day'
         AND (email = ${email.trim().toLowerCase()} OR created_at < now() - interval '10 minutes')`);
  });
  await limiterRedis().del(`${env().REDIS_KEY_PREFIX}rl:${STAFF_RESET_LIMIT_KEYS.platform()}`);
}
