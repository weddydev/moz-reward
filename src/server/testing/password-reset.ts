import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, users } from "@/server/db/schema";
import { sendAdminPasswordLink, sendPasswordResetLink } from "@/server/jobs/password-reset-mail";
import { type transaction, testWorkerTransaction } from "@/server/repos/_base";

/** The job's own transactions, as `moz_worker` on the owner connection: the test server has no worker pool (P0-20). */
const asWorker: typeof transaction = (scope, fn) => {
  if (scope.kind !== "system") throw new Error("password-reset-mail: a system scope only");
  return testWorkerTransaction(db(), scope, () => Promise.resolve(), fn);
};

/**
 * Test-only (APP_ENV=test): the worker's `email:password-reset-link` for one account's requests, and
 * `email:password-reset-admin-link` for those an admin owner sent (P5-14; E2E runs no worker): the job's own function (a fresh token, its audit rows, the mail), then the outbox row is marked done. Returns
 * how many mails went out: 0 until the request's own work, which runs after the page's answer, has left a row.
 *
 * The platform stops at 100 self-service links in 24 h, which every spec and repeat run on one database shares, so links
 * already mailed are made two days old for that count (their expiry stays). The job and the limits themselves:
 * tests/integration/password-reset-service.test.ts.
 */
export async function runPasswordResetMail(email: string): Promise<number> {
  const rows = await db()
    .select({
      row: outbox,
      resetId: sql<string>`${outbox.payload}->'data'->>'resetId'`,
      userId: users.id,
    })
    .from(outbox)
    .innerJoin(users, sql`${users.id}::text = ${outbox.payload}->'data'->>'userId'`)
    .where(
      and(
        eq(outbox.queue, "email"),
        inArray(outbox.jobName, ["password-reset-link", "password-reset-admin-link"]),
        isNull(outbox.dispatchedAt),
        eq(users.email, email.trim().toLowerCase()),
      ),
    )
    .orderBy(asc(outbox.createdAt), asc(outbox.id));
  let sent = 0;
  for (const { row, resetId, userId } of rows) {
    const { id } = row;
    let done: "sent" | "skipped" | "late";
    if (row.jobName === "password-reset-admin-link") {
      const scope = tenantScopeFromOutbox(row);
      if (!scope) throw new Error(`runPasswordResetMail: no scope on outbox row ${id}`);
      done = await sendAdminPasswordLink(scope, { resetId, userId }, asWorker);
    } else {
      done = await sendPasswordResetLink({ resetId, userId }, asWorker);
    }
    if (done === "sent") sent += 1;
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, id));
  }
  if (sent > 0) {
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`
        UPDATE password_resets SET created_at = created_at - interval '2 days'
         WHERE mailed_at IS NOT NULL AND created_at > now() - interval '1 day'`);
    });
  }
  return sent;
}
