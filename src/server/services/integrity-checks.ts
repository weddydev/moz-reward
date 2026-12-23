import "server-only";
import type { ProgrammeVersion } from "@/lib/loyalty/programme";
import { replayLedger } from "@/lib/loyalty/replay";
import type { SystemScope } from "@/server/authz/scope";
import type { IntegrityCheck } from "@/server/db/schema";
import {
  counterPage,
  FIRST_KEY,
  type FoundIssue,
  receiptNumberIssues,
  REQUEST_CHECKS,
  rowIssues,
  versionsOf,
  type Within,
} from "@/server/repos/integrity";

/**
 * The data-integrity checks themselves (P1-17; what each one means: `integrity-job.ts`). Used by the nightly job, over
 * every shop, by the shop move (T-34), over its own shops inside its transaction, and by the load test's reconcile
 * script (P5-11), after a run. Finds, never records or fixes.
 */
export const INTEGRITY_BATCH = { members: 500, rows: 2_000 } as const;

const SINGLE_ROW_CHECKS = ["reward_redeemed_twice", "redeem_not_zero"] as const;

async function counterIssues(
  scope: SystemScope,
  batch: number,
  within: Within | undefined,
): Promise<{ issues: FoundIssue[]; checked: number }> {
  const issues: FoundIssue[] = [];
  const versions = new Map<string, ProgrammeVersion[]>();
  let after = FIRST_KEY;
  let checked = 0;
  for (;;) {
    const page = await counterPage(scope, after, batch, within);
    if (page.members.length === 0) break;
    const missing = [...new Set(page.members.map((m) => m.shopId))].filter(
      (id) => !versions.has(id),
    );
    for (const [shopId, list] of await versionsOf(scope, missing, within))
      versions.set(shopId, list);
    for (const id of missing) if (!versions.has(id)) versions.set(id, []);
    for (const m of page.members) {
      const expected = replayLedger({
        joinedAt: m.joinedAt,
        versions: versions.get(m.shopId) ?? [],
        rows: page.ledger.get(m.id) ?? [],
      });
      if (
        m.progressGold < 0 ||
        expected.progress !== m.progressGold ||
        expected.ingotsCompleted !== m.ingotsCompleted
      ) {
        issues.push({
          check: "membership_counters",
          entity: "memberships",
          entityId: m.id,
          shopId: m.shopId,
          details: {
            progress: m.progressGold,
            ledgerProgress: expected.progress,
            ingots: m.ingotsCompleted,
            ledgerIngots: expected.ingotsCompleted,
          },
        });
      }
    }
    checked += page.members.length;
    const last = page.members[page.members.length - 1];
    if (!last || page.members.length < batch) break;
    after = last.id;
  }
  return { issues, checked };
}

async function pagedIssues(
  run: (after: string) => Promise<{ issues: FoundIssue[]; last: string | null }>,
): Promise<FoundIssue[]> {
  const issues: FoundIssue[] = [];
  let after: string | null = FIRST_KEY;
  while (after !== null) {
    const page = await run(after);
    issues.push(...page.issues);
    after = page.last;
  }
  return issues;
}

export async function findIntegrityIssues(
  scope: SystemScope,
  opts: {
    batch?: { members: number; rows: number };
    /** Runs between two checks (the job renews its lock). */
    between?: () => Promise<void>;
    within?: Within;
  } = {},
): Promise<{ found: Map<IntegrityCheck, FoundIssue[]>; checkedMemberships: number }> {
  const { batch = INTEGRITY_BATCH, within } = opts;
  const between = opts.between ?? (() => Promise.resolve());
  const found = new Map<IntegrityCheck, FoundIssue[]>();
  const counters = await counterIssues(scope, batch.members, within);
  found.set("membership_counters", counters.issues);
  await between();
  found.set(
    "receipt_numbers",
    await pagedIssues((after) => receiptNumberIssues(scope, after, batch.rows, within)),
  );
  for (const check of SINGLE_ROW_CHECKS) {
    await between();
    found.set(
      check,
      await pagedIssues((after) => rowIssues(scope, check, after, batch.rows, within)),
    );
  }
  await between();
  // One pass over requests feeds all three request checks; each still records (and resolves) on its own.
  const requests = await pagedIssues((after) =>
    rowIssues(scope, "requests", after, batch.rows, within),
  );
  for (const check of REQUEST_CHECKS)
    found.set(
      check,
      requests.filter((i) => i.check === check),
    );
  return { found, checkedMemberships: counters.checked };
}
