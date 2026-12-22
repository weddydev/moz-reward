import { open, rm } from "node:fs/promises";
import { mintAdminScope, systemScope } from "@/server/authz/scope";
import { errorSummary } from "@/server/jobs/redact";
import { readActingAdmin } from "@/server/repos/shop-move";
import { fieldKeyring } from "@/server/security/field-keys";
import { purposeKey } from "@/server/security/keys";
import { ArchiveError } from "@/server/shop-move/archive";
import { type ExportReport, exportShops } from "@/server/shop-move/export";
import { closeSignIn, reconcileMoved } from "@/server/shop-move/left-behind";
import {
  MAX_LIST_BYTES,
  type MovedList,
  MovedListError,
  openMovedList,
} from "@/server/shop-move/moved-list";
import { MoveRefused, REFUSALS } from "@/server/shop-move/refusals";
import { type ShopMoveArgs, shopMoveArgs, shopMoveRefusal } from "./shop-move-cli";

/** TEMPORARY (T-34). Lines are counts, table names, shop codes and user ids; only the archive goes to `stdout`. */
export type ShopMoveIo = {
  line: (text: string) => void;
  stdin: AsyncIterable<Uint8Array>;
  stdout: (chunk: Buffer) => Promise<void>;
};
const KEY_BYTES = 32;

async function readAll(input: AsyncIterable<Uint8Array>, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size > limit) throw new MovedListError("stdin is longer than expected");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readKey(input: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const key = await readAll(input, KEY_BYTES);
  if (key.length !== KEY_BYTES)
    throw new ArchiveError("key", `stdin must hold the ${String(KEY_BYTES)}-byte archive key`);
  return key;
}

const listKey = (): Buffer => purposeKey("shop-move-list");
const readList = async (input: AsyncIterable<Uint8Array>): Promise<MovedList> =>
  openMovedList(listKey(), (await readAll(input, MAX_LIST_BYTES)).toString("utf8"));

type Args<C extends ShopMoveArgs["command"]> = Extract<ShopMoveArgs, { command: C }>;
type Env = { appEnv: string | undefined; release: string | undefined };

function printExport(io: ShopMoveIo, r: ExportReport, commit: boolean): void {
  io.line(commit ? "export: archive written" : "export: dry run, nothing written");
  io.line(`shops ${String(r.shops)} (not suspended yet: ${String(r.notSuspended)})`);
  io.line(`people ${String(r.people)}, as "Former member" ${String(r.excluded)}`);
  for (const [table, n] of Object.entries(r.summary.tables)) io.line(`${table} ${String(n)}`);
  io.line(`photo files ${String(r.summary.photos)} of ${String(r.uploads)} uploads (step E)`);
  if (commit) io.line(`digest ${r.summary.digest}`);
}

async function runExport(args: Args<"export">, env: Env, io: ShopMoveIo): Promise<number> {
  const environment = env.appEnv === "staging" || env.appEnv === "test" ? env.appEnv : "local";
  const release = env.release ?? (environment === "staging" && args.commit ? null : "local");
  if (release === null) throw new MovedListError("APP_RELEASE isn't set: the archive must name it");
  const request = {
    shops: args.shops,
    exclude: args.exclude,
    environment,
    release,
    keyring: fieldKeyring(),
  } as const;
  const scope = systemScope("shop-move CLI: export the named UK shops (P6-01, T-34)");
  if (!args.commit || args.list === null) {
    printExport(io, await exportShops(scope, { ...request, commit: null }), false);
    return 0;
  }
  const runKey = await readKey(io.stdin);
  // "wx" and 0600 from the start: never over another run's list, never readable by others.
  const file = await open(args.list, "wx", 0o600);
  let done = false;
  try {
    const report = await exportShops(scope, {
      ...request,
      commit: {
        runKey,
        listKey: listKey(),
        write: io.stdout,
        saveList: async (text) => {
          await file.writeFile(text, "utf8");
          await file.sync();
        },
      },
    });
    done = true;
    printExport(io, report, true);
    return 0;
  } finally {
    runKey.fill(0);
    await file.close();
    if (!done) await rm(args.list, { force: true });
  }
}

async function runReconcile(io: ShopMoveIo): Promise<number> {
  const list = await readList(io.stdin);
  const scope = systemScope("shop-move CLI: rights used since the export (P6-01, T-34)");
  const changes = await reconcileMoved(scope, listKey(), list);
  for (const { id, kinds } of changes) io.line(`${id} ${kinds.join(" ")}`);
  io.line(`reconcile: ${String(changes.length)} of ${String(list.people.length)} people changed`);
  return changes.length === 0 ? 0 : 1;
}

async function runCloseSignIn(args: Args<"close-sign-in">, io: ShopMoveIo): Promise<number> {
  const list = await readList(io.stdin);
  const scope = systemScope("shop-move CLI: close staging sign-in after the move (P6-01, T-34)");
  const role = await readActingAdmin(scope, args.admin);
  if (role === null) {
    io.line("close-sign-in: refused: --admin isn't an active owner or support admin");
    return 2;
  }
  const admin = mintAdminScope({ userId: args.admin, role });
  const { listed, blocked, stillOpen } = await closeSignIn(scope, admin, list, args.commit);
  for (const { id, state } of stillOpen)
    if (args.commit || state !== "open") io.line(`${id} still open: ${state}`);
  io.line(
    args.commit
      ? `close-sign-in: blocked ${String(blocked)} of ${String(listed)}, still open ${String(stillOpen.length)}`
      : `close-sign-in: dry run, would block ${String(stillOpen.filter((s) => s.state === "open").length)} of ${String(listed)}`,
  );
  return stillOpen.some((s) => args.commit || s.state !== "open") ? 1 : 0;
}

/**
 * The `shop-move` CLI without its process wiring, so tests can run it and read every line. `prepare` opens the worker's
 * pools and runs the boot checks, after the arguments and the environment have been accepted.
 * Exit codes: 0 done and nothing left to do; 1 refused by the data, failed, changes found, or sign-ins still open;
 * 2 bad arguments, the wrong environment or admin.
 */
export async function shopMoveMain(
  argv: readonly string[],
  env: Env,
  io: ShopMoveIo,
  prepare: () => Promise<void>,
): Promise<number> {
  const refusal = shopMoveRefusal(env.appEnv);
  if (refusal) {
    io.line(`shop-move: ${refusal}`);
    return 2;
  }
  const args = shopMoveArgs(argv);
  if ("error" in args) {
    io.line(`shop-move: ${args.error}`);
    return 2;
  }
  try {
    await prepare();
    switch (args.command) {
      case "export":
        return await runExport(args, env, io);
      case "reconcile":
        return await runReconcile(io);
      case "close-sign-in":
        return await runCloseSignIn(args, io);
    }
  } catch (e) {
    if (e instanceof MoveRefused) {
      for (const { kind, id } of e.refusals) io.line(`${id} ${REFUSALS[kind]}`);
      io.line(`shop-move: ${e.message}; nothing was exported`);
    } else if (e instanceof MovedListError || e instanceof ArchiveError)
      io.line(`shop-move: failed: ${e.message}`);
    else io.line(`shop-move: failed: ${errorSummary(e)}`);
    return 1;
  }
}
