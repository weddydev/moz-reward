import { parseArgs } from "node:util";
import {
  liveRecoveries,
  phoneHashState,
  RehashError,
  rehashPhones,
  rehashPreflight,
} from "@/server/jobs/rehash";
import { lookupKeyId, ROTATION } from "@/server/security/key-rotation";

/** Where the CLI's lines go: ids and counts only, never a phone, a hash or a key. */
export type KeysRehashIo = { log: (line: string) => void; error: (line: string) => void };

function parse(argv: readonly string[]): { dryRun: boolean; batchSize?: number } | string {
  let values: { "dry-run": boolean; "batch-size"?: string | undefined };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { "dry-run": { type: "boolean", default: false }, "batch-size": { type: "string" } },
      strict: true,
    }));
  } catch (err) {
    return (err as Error).message;
  }
  const dryRun = values["dry-run"];
  if (values["batch-size"] === undefined) return { dryRun };
  const batchSize = Number(values["batch-size"]);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000)
    return "--batch-size must be a whole number from 1 to 5000";
  return { dryRun, batchSize };
}

/**
 * The `keys:rehash` CLI (scripts/keys-rehash.ts) without its process wiring, so tests can run it and read every line.
 * `prepare` picks the worker's database pool and runs the boot checks.
 * Exit codes: 0 = done, or a dry run that opened every phone (also when some are still on another
 * key: read its count, not the exit code); 1 = stopped (unlisted column, unknown data-key id, a phone that doesn't
 * open) or phones left on another key; 2 = bad arguments. A throw = failed, safe to run again.
 */
export async function keysRehashMain(
  argv: readonly string[],
  io: KeysRehashIo,
  prepare: () => Promise<void>,
): Promise<number> {
  const args = parse(argv);
  if (typeof args === "string") {
    io.error(`keys:rehash: ${args}`);
    return 2;
  }
  await prepare();
  io.log(`keys:rehash: lookup key id "${lookupKeyId()}"`);
  const live = await liveRecoveries();
  io.log(
    `keys:rehash: account recoveries in progress (left as they are): open=${String(live.open)} approved=${String(live.approved)}`,
  );
  try {
    if (args.dryRun) {
      for (const [purpose, r] of Object.entries(ROTATION))
        io.log(`keys:rehash: ${purpose}: ${r.effect}: ${r.note}`);
      await rehashPreflight();
      const state = await phoneHashState(args.batchSize);
      io.log(
        `keys:rehash: ${String(state.stale)} of ${String(state.phones)} phone(s) are hashed with another key`,
      );
      io.log("keys:rehash: dry run, nothing changed");
      return 0;
    }
    const result = await rehashPhones(args.batchSize ? { batchSize: args.batchSize } : {});
    io.log(
      `keys:rehash: re-hashed ${String(result.rehashed)} phone(s) in ${String(result.batches)} batch(es), ${String(result.left)} of ${String(result.phones)} left on another key`,
    );
    if (result.left > 0) {
      io.error(
        `keys:rehash: FAIL, ${String(result.left)} phone(s) still hashed with another key: a web or worker process is still writing with the old key (redeploy, then run again)`,
      );
      return 1;
    }
    io.log(`keys:rehash: PASS, every phone is on lookup key id "${result.lookupKeyId}"`);
    return 0;
  } catch (err) {
    if (!(err instanceof RehashError)) throw err;
    io.error(`keys:rehash: STOPPED, ${err.message}`);
    return 1;
  }
}
