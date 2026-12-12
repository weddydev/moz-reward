/**
 * `pnpm fraud:latency [--awards N | --make-awards N] [--timeout S]` (P4-08 acceptance "flag raised p95 < 60 s after the
 * triggering award on staging"; plan §5 "Test-only tooling", design check S9). It measures awards at the demo shop
 * from the award's receipt to the moment its `fraud:award-check` job ran (the replay marker and any flag are written in
 * that one transaction; the flag's own time when there is one). It waits until every one of them was checked or the
 * timeout passes, then prints p50 / p95 / max.
 *  - Default, read only: the last N awards at the demo shop (default 20), made before by someone else.
 *  - `--make-awards N` (1–30; DECISIONS 2026-12-11 "P4-08 step I — fraud:latency makes its own staging awards"): first
 *    makes N awards itself through the normal request + approval services (the demo members ask, the demo staff
 *    account approves; receipts carry "fraud:latency probe"), then measures exactly those. Staging and test only,
 *    demo shop only (`assertMakeAwardsAllowed`, checked before anything connects).
 * Exit codes: 0 = every award checked and p95 < 60 s; 1 = slower, awards not checked in time, or fewer awards made
 * than asked; 2 = bad arguments or refused (APP_ENV other than local, test or staging, never production; with
 * `--make-awards`, other than staging or test).
 */
import "./load-env";
import { sql } from "drizzle-orm";
import { systemScope } from "@/server/authz/scope";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { DEMO_MEMBERS } from "@/server/db/demo-engagement";
import { DEMO_ACCOUNTS } from "@/server/db/demo-seed";
import { DEMO_BREW_OWNER_ID, DEMO_BREW_SHOP_ID } from "@/server/demo-ids";
import { env } from "@/server/env";
import { readSnapshot } from "@/server/repos/_base";
import {
  assertLatencyRunAllowed,
  assertMakeAwardsAllowed,
  type LatencyArgs,
  latencyVerdict,
  parseLatencyArgs,
} from "./lib/fraud-latency";
import { makeProbeAwards } from "./lib/fraud-latency-awards";

type Row = { receipt_id: string; awarded_at: Date; checked_at: Date | null };

/** The shop `--make-awards` awards at: the one checked against the demo shop is the one awarded at (review L2). */
const probeShopId: string = DEMO_BREW_SHOP_ID;

async function main(): Promise<number> {
  let args: LatencyArgs;
  try {
    assertLatencyRunAllowed(env().APP_ENV);
    args = parseLatencyArgs(process.argv.slice(2));
    if (args.makeAwards > 0) assertMakeAwardsAllowed(env().APP_ENV, probeShopId, DEMO_BREW_SHOP_ID);
  } catch (err) {
    console.error(`fraud:latency: ${(err as Error).message}`);
    return 2;
  }
  setDbProcess("worker");
  await bootOrExit(runBootChecks);
  let made: string[] | null = null;
  if (args.makeAwards > 0) {
    const staff = DEMO_ACCOUNTS.find((a) => a.key === "staff");
    if (!staff) throw new Error("the demo staff account is missing from DEMO_ACCOUNTS");
    // The seed-only demo members (no credential, never sign in), not the demo customer whose inbox is real.
    const outcome = await makeProbeAwards({
      shopId: probeShopId,
      approverId: staff.id,
      ownerId: DEMO_BREW_OWNER_ID,
      customerIds: DEMO_MEMBERS.map((m) => m.id),
      n: args.makeAwards,
    });
    for (const s of outcome.skipped)
      console.warn(`fraud:latency: skipped demo member ${s.customerId} (${s.why})`);
    console.warn(
      `fraud:latency: made ${String(outcome.made.length)}/${String(args.makeAwards)} probe award(s) at the demo shop`,
    );
    if (outcome.made.length < args.makeAwards) {
      console.error(
        "fraud:latency: FAIL (fewer awards made than asked; re-seed the demo or try after UK midnight)",
      );
      return 1;
    }
    made = outcome.made.map((a) => a.receiptId);
  }
  const scope = systemScope("fraud-latency cli: read award check times");
  const deadline = Date.now() + args.timeoutMs;
  const which = made
    ? sql`r.id IN (${sql.join(
        made.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql`r.shop_id = ${DEMO_BREW_SHOP_ID}::uuid`;
  let rows: Row[] = [];
  for (;;) {
    rows = await readSnapshot(scope, (q) =>
      q.execute<Row>(sql`
        SELECT r.id AS receipt_id, r.created_at AS awarded_at,
               coalesce((SELECT min(f.created_at) FROM fraud_flags f
                          WHERE f.entity = 'receipt' AND f.entity_id = r.id), e.processed_at) AS checked_at
          FROM receipts r
          LEFT JOIN fraud_award_events e ON e.receipt_id = r.id
         WHERE ${which}
         ORDER BY r.created_at DESC
         LIMIT ${args.awards}`),
    );
    if (rows.length === args.awards && rows.every((r) => r.checked_at !== null)) break;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  if (rows.length < args.awards) {
    console.error(
      `fraud:latency: only ${String(rows.length)} award(s) at the demo shop; make ${String(args.awards)} first`,
    );
    return 1;
  }
  const latencies = rows
    .filter((r) => r.checked_at !== null)
    .map((r) => new Date(r.checked_at as Date).getTime() - new Date(r.awarded_at).getTime());
  const v = latencyVerdict(latencies, rows.length - latencies.length);
  const s = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "n/a");
  console.warn(
    `fraud:latency: ${String(latencies.length)}/${String(rows.length)} awards checked; p50 ${s(v.p50)}, p95 ${s(v.p95)}, max ${s(v.max)}`,
  );
  if (!v.pass) {
    console.error(
      `fraud:latency: FAIL (${v.missing > 0 ? `${String(v.missing)} not checked in time` : "p95 ≥ 60 s"})`,
    );
    return 1;
  }
  console.warn("fraud:latency: PASS, p95 < 60 s");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`fraud:latency: ${(err as Error).message}`);
    process.exit(1);
  },
);
