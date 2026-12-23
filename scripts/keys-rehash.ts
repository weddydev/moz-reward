/**
 * `pnpm keys:rehash [--dry-run] [--batch-size N]` (P5-14, RUNBOOK §62): after a new `BLIND_INDEX_KEY`, makes every
 * customer's phone lookup value again from the sealed phone. `--dry-run` opens every phone, prints what the rotation
 * does to everything else made with the key, and changes nothing. Exit codes: scripts/lib/keys-rehash-main.ts.
 * Safe to run again at any time: an interrupted run rolled back at most one batch. On the host:
 * `sudo docker exec moz-<env>-worker-1 node cli/keys-rehash.mjs`.
 */
import "./load-env";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { errorSummary } from "@/server/jobs/redact";
import { keysRehashMain } from "./lib/keys-rehash-main";

keysRehashMain(
  process.argv.slice(2),
  {
    log: (line) => {
      console.warn(line);
    },
    error: (line) => {
      console.error(line);
    },
  },
  async () => {
    setDbProcess("worker");
    await bootOrExit(runBootChecks);
  },
).then(
  (code) => process.exit(code),
  (err: unknown) => {
    // Summary only: a pg error's `detail` and drizzle's params can quote profile values.
    console.error(`keys:rehash: failed (safe to run again): ${errorSummary(err)}`);
    process.exit(1);
  },
);
