/**
 * P5-11: no lost jobs and no duplicate side effects across a load or restart run (docs/plans/p5-11.md). Read-only.
 *
 *   load-reconcile read [--since <takenAt>]      one reading as JSON on stdout (outbox, queues, integrity checks)
 *   load-reconcile compare <before> <after>      two saved readings; needs no database
 *
 * Take the second reading once the queues are empty, with `--since` set to the first one's `takenAt`. On this machine:
 * `pnpm exec tsx --import ./scripts/server-only-hook.mjs scripts/load-reconcile.ts …`; on the host `read` runs in the
 * worker container: `sudo docker exec moz-<env>-worker-1 node cli/load-reconcile.mjs read > before.json`.
 * Exit 0 = read, or nothing lost or doubled; 1 = a mismatch (each on its own line) or a failed read; 2 = bad arguments.
 */
import "./load-env";
import { readFileSync } from "node:fs";
import { isDirectRun } from "@/lib/is-direct-run";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { closeQueues } from "@/server/jobs/queues";
import { errorSummary } from "@/server/jobs/redact";
import { compareSnapshots, parseSnapshot, reconcileArgs } from "./lib/load-reconcile";
import { readSnapshot } from "./lib/load-reconcile-db";

async function main(argv: readonly string[]): Promise<number> {
  const args = reconcileArgs(argv);
  if ("error" in args) {
    console.error(`load-reconcile: ${args.error}`);
    return 2;
  }
  if (args.command === "compare") {
    const result = compareSnapshots(
      parseSnapshot(readFileSync(args.before, "utf8")),
      parseSnapshot(readFileSync(args.after, "utf8")),
    );
    for (const line of result.lines) console.warn(line);
    return result.mismatches.length === 0 ? 0 : 1;
  }
  setDbProcess("worker");
  await bootOrExit(runBootChecks);
  process.stdout.write(`${JSON.stringify(await readSnapshot(args.since), null, 1)}\n`);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  void main(process.argv.slice(2))
    .catch((err: unknown) => {
      console.error(`load-reconcile: failed (read-only, safe to run again): ${errorSummary(err)}`);
      return 1;
    })
    .then(async (code) => {
      await closeQueues().catch(() => undefined);
      process.exit(code);
    });
}
