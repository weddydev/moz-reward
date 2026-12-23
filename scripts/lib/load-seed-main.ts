import { dbAs } from "@/server/db/client";
import {
  type LoadSizes,
  loadRemovalPreview,
  removeLoadSeed,
  runFanoutSeed,
  runLoadSeed,
} from "@/server/db/load-seed";
import { type FanoutDeps, runFanout } from "./load-fanout";
import { type OffersDeps, runLoadOffers } from "./load-offers";
import { lateUploadNote, loadSeedArgs, loadSeedRefusal, writeSecretFile } from "./load-seed-cli";
import { mintLoadSessions } from "./load-sessions";

/** Where the CLI's lines go: counts and outcomes only, never a token, cookie, cookie name or email. */
export type LoadSeedIo = { log: (line: string) => void; error: (line: string) => void };

/**
 * The `load-seed` CLI (scripts/load-seed.ts) without its process wiring, so tests can run it and read every line it
 * prints. `prepare` picks the process's database pools (`web` for sessions as moz_auth, `worker` for data as
 * moz_worker) and runs the boot checks; tests pass a no-op (the test process holds every pool).
 * Exit codes: 0 done (or `fanout` / `offers` PASS); 1 rows left after `remove` (load, Market or an open moderation
 * item on a load listing), or `fanout` / `offers` FAIL; 2 refused or bad arguments (a
 * throw = failed, safe to re-run).
 */
export async function loadSeedMain(
  argv: readonly string[],
  env: {
    appEnv: string | undefined;
    flag: string | undefined;
    /** Every database URL of this process (a local run needs them all on localhost). */
    databaseUrls?: readonly (string | undefined)[];
  },
  io: LoadSeedIo,
  prepare: (kind: "web" | "worker") => Promise<void>,
  /** Tests only: smaller data than the launch tier. */
  sizes?: LoadSizes,
  /** Tests only: the fan-out timer's clock, sleep and limits. */
  fanoutDeps?: FanoutDeps,
  /** Tests only: the load offers' delivery poll (clock, sleep, limits). */
  offersDeps?: OffersDeps,
): Promise<number> {
  const args = loadSeedArgs(argv);
  if ("error" in args) {
    io.error(`load-seed: ${args.error}`);
    return 2;
  }
  const refusal = loadSeedRefusal(env.appEnv, env.flag, env.databaseUrls);
  if (refusal) {
    io.error(`load-seed: refused: ${refusal}`);
    return 2;
  }

  if (args.command === "sessions") {
    await prepare("web");
    const tokens = await mintLoadSessions(args.customers);
    writeSecretFile(args.out, JSON.stringify(tokens));
    io.log(
      `load-seed: ${String(tokens.staff.length)} staff and ${String(tokens.customers.length)} customer session(s) until ${tokens.expiresAt}`,
    );
    return 0;
  }

  await prepare("worker");
  if (args.command === "fanout") return runFanout(io, fanoutDeps);
  if (args.command === "offers") return runLoadOffers(io, offersDeps);
  if (args.command === "seed" && "fanout" in args) {
    const counts = await runFanoutSeed(dbAs("system"), args.fanout);
    io.log(`load-seed: fan-out shop seeded ${JSON.stringify(counts)}`);
    return 0;
  }
  if (args.command === "seed") {
    const counts = await runLoadSeed(dbAs("system"), sizes);
    io.log(`load-seed: seeded ${JSON.stringify(counts)}`);
    return 0;
  }
  // What is about to go, before anything goes (P5-11): the seed's own rows by their fixed ids, and what other
  // accounts attached to a load shop (it goes with the shop by cascade).
  const { attached, ...found } = await loadRemovalPreview(dbAs("system"));
  io.log(
    `load-seed: ${args.dryRun ? "would remove" : "removing"} ${JSON.stringify(found)}; other accounts' memberships in load shops ${String(attached)}`,
  );
  if (args.dryRun) return 0;
  const { left, marketLeft, moderationOpen, ledgerKept, consentsKept } = await removeLoadSeed(
    dbAs("system"),
  );
  const clean =
    [...Object.values(left), ...Object.values(marketLeft)].every((n) => n === 0) &&
    moderationOpen === 0;
  const moderation =
    moderationOpen === 0
      ? ""
      : `; ${String(moderationOpen)} open moderation item(s) still name a load listing: close them`;
  io.log(
    `load-seed: ${clean ? "removed" : "NOT all removed"}; left ${JSON.stringify(left)}; market ${JSON.stringify(marketLeft)}${moderation}; ${String(ledgerKept)} ledger row(s) and ${String(consentsKept)} consent record(s) kept (append-only)${lateUploadNote(found.uploads)}`,
  );
  return clean ? 0 : 1;
}
