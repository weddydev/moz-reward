/**
 * P2-16 step H: runs the load seed's library against the E2E database for `load-seed.spec.ts`, in its own Node
 * process (the Playwright process can't load server-only code). The CLI's staging gate is not used here: this is
 * the test process (`APP_ENV=test`, all role pools), like the integration tests. Tokens go to an owner-only file,
 * never to stdout. Usage: `tsx --import ./scripts/server-only-hook.mjs tests/e2e/support/load-seed-run.ts
 * seed <file> | remove`.
 */
import "../../../scripts/load-env";
import { closeDbPools, dbAs, setDbProcess } from "@/server/db/client";
import { removeLoadSeed, runLoadSeed } from "@/server/db/load-seed";
import { errorSummary } from "@/server/jobs/redact";
import { writeSecretFile } from "../../../scripts/lib/load-seed-cli";
import { mintLoadSessions } from "../../../scripts/lib/load-sessions";

/** Small: every plan state, an owner and a staff member, two customers. */
const SIZES = { shops: 20, customers: 4, staff: 2, owners: 1 };

async function main(): Promise<void> {
  const [command, out] = process.argv.slice(2);
  setDbProcess("test");
  if (command === "seed" && out) {
    await runLoadSeed(dbAs("system"), SIZES);
    writeSecretFile(out, JSON.stringify(await mintLoadSessions(2)));
  } else if (command === "remove") {
    await removeLoadSeed(dbAs("system"));
  } else {
    throw new Error("usage: load-seed-run seed <file> | remove");
  }
  await closeDbPools();
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    // errorSummary drops query text and parameters (no test token reaches the CI log).
    console.error(`load-seed-run: ${errorSummary(err)}`);
    process.exit(1);
  },
);
