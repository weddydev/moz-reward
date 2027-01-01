/**
 * P4-08 step G: the worker's step for one fraud flag's action (reverse, staff suspension, game void, contact), for
 * `admin-fraud.spec.ts`. The E2E server runs no worker and the web process has no worker pool (P0-20), so the real job
 * (`runFlagAction`, src/server/jobs/fraud-actions.ts) runs here in its own Node process with the worker's pools, as
 * the admin who asked (their live role), first attempt, exactly as the worker would take the outbox row. Usage:
 * `tsx --import ./scripts/server-only-hook.mjs tests/e2e/support/fraud-flag-job-run.ts <flagId>`.
 */
import "../../../scripts/load-env";
import { eq } from "drizzle-orm";
import { mintAdminScope } from "@/server/authz/scope";
import { closeDbPools, setDbProcess, testOwnerDb } from "@/server/db/client";
import { adminMembers, fraudFlags } from "@/server/db/schema";
import { type FlagActionKind, runFlagAction } from "@/server/jobs/fraud-actions";
import { errorSummary } from "@/server/jobs/redact";
import type { Job } from "bullmq";

const KIND: Record<string, FlagActionKind> = {
  reversal_requested: "reverse",
  staff_suspension_requested: "staff-suspend",
  void_requested: "game-void",
  shop_contacted: "contact",
};

async function main(): Promise<void> {
  const flagId = process.argv[2] ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(flagId)) throw new Error("usage: fraud-flag-job-run <flagId>");
  setDbProcess("worker");
  const [row] = await testOwnerDb()
    .select({ resolution: fraudFlags.resolution, resolvedBy: fraudFlags.resolvedBy })
    .from(fraudFlags)
    .where(eq(fraudFlags.id, flagId));
  const kind = row?.resolution ? KIND[row.resolution] : undefined;
  if (!row?.resolvedBy || !kind)
    throw new Error(`nothing pending on the flag (${String(row?.resolution)})`);
  const [admin] = await testOwnerDb()
    .select({ role: adminMembers.role })
    .from(adminMembers)
    .where(eq(adminMembers.userId, row.resolvedBy));
  if (!admin) throw new Error("the asking admin is gone");
  const first = { attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job;
  await runFlagAction(
    kind,
    { flagId },
    mintAdminScope({ userId: row.resolvedBy, role: admin.role }),
    first,
  );
  await closeDbPools();
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(`fraud-flag-job-run: ${errorSummary(err)}`);
    process.exit(1);
  },
);
