/**
 * `pnpm db:explain`'s seed child (P5-08 step G): the launch-tier load seed (`runLoadSeed`, 200 shops, 50,000
 * members, ≥ 50k ledger rows) and its sessions (`mintLoadSessions`) on the throwaway Postgres db:explain started.
 * Run only by scripts/db-explain.ts, which passes that database's role URLs in the environment (APP_ENV=test: all
 * role pools in one process, as `pnpm test:scale` runs the same function). Not the staging-only `load:seed` CLI.
 * Args: <token file> <customer sessions> [members]; writes the token file owner-only.
 */
import "./load-env";
import { dbAs, setDbProcess } from "@/server/db/client";
import { LOAD_SIZES, runLoadSeed } from "@/server/db/load-seed";
import { writeSecretFile } from "./lib/load-seed-cli";
import { mintLoadSessions } from "./lib/load-sessions";

async function main(): Promise<void> {
  const [out, customersArg, membersArg] = process.argv.slice(2);
  if (!out) throw new Error("usage: db-explain-seed <token file> <customers> [members]");
  if (!process.env.DB_EXPLAIN_CHILD) throw new Error("run through `pnpm db:explain` only");
  setDbProcess("test");
  const members = membersArg ? Number(membersArg) : LOAD_SIZES.customers;
  const t0 = Date.now();
  const counts = await runLoadSeed(dbAs("system"), { ...LOAD_SIZES, customers: members });
  console.warn(
    `[db-explain] load seed ${JSON.stringify(counts)} in ${String(Math.round((Date.now() - t0) / 1000))} s`,
  );
  const tokens = await mintLoadSessions(Number(customersArg ?? 1_000));
  writeSecretFile(out, JSON.stringify(tokens));
  console.warn(
    `[db-explain] ${String(tokens.staff.length)} staff and ${String(tokens.customers.length)} customer sessions minted`,
  );
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(`[db-explain] seed failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
