/**
 * `load-seed` (P2-16 step H, AC4; RUNBOOK P2 load test): the launch-tier load test's data and sessions, staging
 * only. Three commands, each in the container whose database role it needs (P0-20: no process holds both pools;
 * secrets come from that container's env, never from the command line; DECISIONS "P2-16 H build"). The flag is
 * given per command (`-e LOAD_SEED_ALLOWED=1`), never left standing in staging's env, so each run is a deliberate
 * two-part opt-in:
 *
 *   sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs seed      # data, moz_worker
 *   sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-web-1-1 node cli/load-seed.mjs sessions --out /tmp/load-tokens.json [--customers 1000]
 *   sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove    # sessions go with the users
 *
 * P3-14 criterion 4 (announcement fan-out, RUNBOOK; laptop wrapper scripts/staging-fanout-run.sh), worker container:
 *
 *   ... node cli/load-seed.mjs seed --fanout 10000   # only the fan-out shop: 10,000 opted-in members, its owner
 *   ... node cli/load-seed.mjs fanout                # one announcement as its owner, timed; PASS/FAIL against 10 min
 *
 * P5-11 (docs/plans/p5-11.md): `remove --dry-run` prints what `remove` would delete; `remove` prints the same counts
 * before it deletes. `pnpm load:seed <command>` runs it on a developer's own machine.
 *
 * `sessions` deletes the old load sessions first, so run it after every `seed`. Refuses unless `LOAD_SEED_ALLOWED=1`
 * and `APP_ENV=staging`, or `APP_ENV` local/test with every database URL on localhost (production boot refuses the flag itself, env.ts; the production image doesn't contain
 * this CLI at all, bundle-cli.ts). Prints counts only: never a token, cookie or email. Exit codes: 0 done (`fanout`: PASS);
 * 1 failed (safe to run again), rows left after `remove` or `fanout` FAIL; 2 refused or bad arguments.
 */
import "./load-env";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { errorSummary } from "@/server/jobs/redact";
import { loadSeedMain } from "./lib/load-seed-main";

loadSeedMain(
  process.argv.slice(2),
  {
    appEnv: process.env.APP_ENV,
    flag: process.env.LOAD_SEED_ALLOWED,
    databaseUrls: Object.entries(process.env)
      .filter(([name, url]) => name.startsWith("DATABASE_URL") && url)
      .map(([, url]) => url),
  },
  {
    log: (line) => {
      console.warn(line);
    },
    error: (line) => {
      console.error(line);
    },
  },
  async (kind) => {
    setDbProcess(kind);
    await bootOrExit(runBootChecks);
  },
).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`load-seed: failed (safe to run again): ${errorSummary(err)}`);
    process.exit(1);
  },
);
