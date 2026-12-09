import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { adminInvites, failedJobs, outbox, users } from "@/server/db/schema";
import { sendAdminInviteMail } from "@/server/jobs/admin-team-mail";

/**
 * Test-only (APP_ENV=test): the worker's `email:admin-invite` for the open admin invites to one address (P2-15 step F;
 * E2E runs no worker). Each undispatched outbox row of that job for those invites runs the job's own function under
 * the owner who queued it (`tenantScopeFromOutbox`, as the worker does: a fresh token, audited, then the mail); only
 * the inviter's first name is read on the owner connection, since the web process has no system pool. The row is then
 * marked done. Returns how many mails went out. The job itself: tests/integration/admin-team.test.ts.
 */
export async function runAdminInviteMail(email: string): Promise<number> {
  const ids = (
    await db()
      .select({ id: adminInvites.id })
      .from(adminInvites)
      .where(eq(adminInvites.email, email.trim().toLowerCase()))
  ).map((r) => r.id);
  if (ids.length === 0) return 0;
  const rows = await db()
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "email"),
        eq(outbox.jobName, "admin-invite"),
        isNull(outbox.dispatchedAt),
      ),
    )
    .orderBy(asc(outbox.createdAt), asc(outbox.id));
  let sent = 0;
  for (const row of rows) {
    const inviteId = (row.payload as { data: { inviteId?: string } }).data.inviteId ?? "";
    if (!ids.includes(inviteId)) continue;
    const scope = tenantScopeFromOutbox(row);
    if (!scope) throw new Error(`runAdminInviteMail: no scope on outbox row ${row.id}`);
    const outcome = await sendAdminInviteMail(scope, inviteId, { inviterName: firstName });
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, row.id));
    if (outcome === "sent") sent += 1;
  }
  return sent;
}

async function firstName(userId: string): Promise<string> {
  const [row] = await db()
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.name.trim().split(/\s+/)[0] || "An admin owner";
}

/**
 * Test-only: dead letters on the System page (P2-15 step F), newest first as the worker records them. `erased` gives
 * the payload an erasure leaves (retry refused, discard only). Returns the rows' ids in the order given.
 */
export async function seedFailedJobs(
  jobs: ReadonlyArray<{ jobName: string; error: string; erased?: boolean | undefined }>,
): Promise<string[]> {
  if (jobs.length === 0) return [];
  // Matched back by the random job id, not the name: two seeded jobs may share a name (review L-8).
  const seeded = jobs.map((j) => ({ ...j, jobId: randomUUID() }));
  const rows = await db()
    .insert(failedJobs)
    .values(
      seeded.map((j) => ({
        queue: "email",
        jobName: j.jobName,
        jobId: j.jobId,
        payload: j.erased ? { redacted: "erasure" } : { v: 1 },
        error: j.error,
        attempts: 3,
      })),
    )
    .returning({ id: failedJobs.id, jobId: failedJobs.jobId });
  return seeded.map((j) => rows.find((r) => r.jobId === j.jobId)?.id ?? "");
}
