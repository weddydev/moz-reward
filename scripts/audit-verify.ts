/**
 * `pnpm audit:verify` (P5-07 step C, SECURITY §12, RUNBOOK §47): the daily audit-chain check, now. Walks the chain
 * through the manifests read from the write-once audit bucket and rebuilds every hour still in the database, comparing
 * it byte for byte with its locked object (design check HIGH-2: never against hashes stored in the database). Any
 * problem raises the critical `audit.integrity` alert, as the 05:40 job does.
 * Exit codes: 0 = the chain verifies; 1 = problems (listed: check, object key, seq; no row content) or the run failed;
 * 2 = bad arguments. Read-only, safe to run any time. On the host:
 * `sudo docker exec moz-<env>-worker-1 node cli/audit-verify.mjs`.
 */
import "./load-env";
import { parseArgs } from "node:util";
import { systemScope } from "@/server/authz/scope";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { errorSummary } from "@/server/jobs/redact";
import { verifyAuditExport } from "@/server/services/audit-export-job";

async function main(): Promise<number> {
  try {
    parseArgs({ options: {}, strict: true });
  } catch (err) {
    console.error(`audit:verify: ${(err as Error).message}`);
    return 2;
  }
  setDbProcess("worker");
  await bootOrExit(runBootChecks);
  const started = Date.now();
  const r = await verifyAuditExport(systemScope("audit-verify cli"));
  console.warn(
    `audit:verify: ${String(r.objects)} object(s), ${String(r.checked)} hour(s) rebuilt and compared, ${String(r.retired)} retired by retention, in ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
  if (!r.ok) {
    for (const p of r.problems)
      console.error(
        `audit:verify:   ${p.check}${p.seq ? ` seq ${String(p.seq)}` : ""}${p.key ? ` ${p.key}` : ""}`,
      );
    console.error(`audit:verify: FAIL, ${String(r.problems.length)} problem(s): RUNBOOK §47`);
    return 1;
  }
  console.warn("audit:verify: PASS");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`audit:verify: failed (read-only, safe to run again): ${errorSummary(err)}`);
    process.exit(1);
  },
);
