import { open, rm } from "node:fs/promises";
import { mintAdminScope, systemScope } from "@/server/authz/scope";
import { errorSummary } from "@/server/jobs/redact";
import { readActingAdmin } from "@/server/repos/shop-move";
import { fieldKeyring } from "@/server/security/field-keys";
import { purposeKey } from "@/server/security/keys";
import { ArchiveError } from "@/server/shop-move/archive";
import { type ExportReport, exportShops } from "@/server/shop-move/export";
import { importShops } from "@/server/shop-move/import";
import {
  closeSignIn,
  NotAcceptableError,
  countOpenSignIns,
  reconcileMoved,
} from "@/server/shop-move/left-behind";
import {
  MAX_LIST_BYTES,
  type MovedList,
  MovedListError,
  openMovedList,
} from "@/server/shop-move/moved-list";
import { cleanFiles } from "@/server/shop-move/photo-files";
import { ImportRefused, MoveRefused, REFUSALS } from "@/server/shop-move/refusals";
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
type Env = {
  appEnv: string | undefined;
  release: string | undefined;
  /** Caddy's MAINTENANCE, as the host script reads it: `on` while visitors get the maintenance page. */
  maintenance?: string | undefined;
};

function printExport(io: ShopMoveIo, r: ExportReport, commit: boolean): void {
  io.line(commit ? "export: archive written" : "export: dry run, nothing written");
  io.line(`shops ${String(r.shops)} (not suspended yet: ${String(r.notSuspended)})`);
  io.line(`people ${String(r.people)}, as "Former member" ${String(r.excluded)}`);
  for (const [table, n] of Object.entries(r.summary.tables)) io.line(`${table} ${String(n)}`);
  io.line(`photo files ${String(r.summary.photos)} of ${String(r.uploads)} uploads`);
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

/** The key is the first 32 bytes of stdin; the archive is the rest. */
async function splitKey(
  input: AsyncIterable<Uint8Array>,
): Promise<{ key: Buffer; rest: AsyncIterable<Uint8Array> }> {
  const chunks = input[Symbol.asyncIterator]();
  let held = Buffer.alloc(0);
  while (held.length < KEY_BYTES) {
    const next = await chunks.next();
    if (next.done)
      throw new ArchiveError("key", `stdin must start with the ${String(KEY_BYTES)}-byte key`);
    held = Buffer.concat([held, next.value]);
  }
  async function* rest(): AsyncGenerator<Uint8Array, void, undefined> {
    try {
      yield held.subarray(KEY_BYTES);
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) yield next.value;
    } finally {
      await chunks.return?.();
    }
  }
  return { key: Buffer.from(held.subarray(0, KEY_BYTES)), rest: rest() };
}

async function runImport(args: Args<"import">, env: Env, io: ShopMoveIo): Promise<number> {
  const environment = env.appEnv === "production" || env.appEnv === "test" ? env.appEnv : "local";
  const release = env.release ?? (environment === "production" ? null : "local");
  if (release === null)
    throw new ImportRefused("APP_RELEASE isn't set: it must match the archive's");
  const { key, rest } = await splitKey(io.stdin);
  try {
    const r = await importShops(systemScope("shop-move CLI: import the archive (P6-01, T-34)"), {
      runKey: key,
      archive: rest,
      environment,
      release,
      keyring: fieldKeyring(),
      blindIndexKey: purposeKey("blind-index"),
      launchAt: args.launchAt,
      commit: args.expect === null ? null : { expect: args.expect },
      warn: io.line,
    });
    if (r.state === "already-imported") {
      io.line(`import: ${String(r.shops)} shops, all already imported; nothing changed`);
      return 0;
    }
    io.line(r.state === "done" ? "import: done" : "import: dry run, nothing written");
    io.line(`shops ${String(r.shops)}, open at ${args.launchAt.toISOString()}`);
    io.line(`people ${String(r.people)}, already there ${String(r.alreadyHere)}`);
    io.line(`as "Former member" ${String(r.excluded)}`);
    for (const [table, n] of Object.entries(r.tables)) io.line(`${table} ${String(n)}`);
    io.line(`photo files ${String(r.photos)}`);
    io.line(`expect ${r.expect}`);
    return 0;
  } finally {
    key.fill(0);
  }
}

async function runCleanFiles(args: Args<"clean-files">, io: ShopMoveIo): Promise<number> {
  const scope = systemScope("shop-move CLI: files of shops that aren't here (P6-01, T-34)");
  const { files, others } = await cleanFiles(scope, args.shops, args.commit);
  io.line(
    args.commit
      ? `clean-files: removed ${String(files)} files`
      : `clean-files: dry run, would remove ${String(files)} files`,
  );
  if (others > 0) io.line(`left alone ${String(others)}: not written by an import, look at them`);
  return others > 0 ? 1 : 0;
}

async function runReconcile(args: Args<"reconcile">, io: ShopMoveIo): Promise<number> {
  const list = await readList(io.stdin);
  const scope = systemScope("shop-move CLI: rights used since the export (P6-01, T-34)");
  const changes = await reconcileMoved(scope, listKey(), list);
  if (args.signIns) {
    const { open, of } = await countOpenSignIns(scope, list);
    io.line(`sign-ins: ${String(open)} of ${String(of)} still open on staging`);
  }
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
  let report;
  try {
    report = await closeSignIn(scope, admin, list, args.operator, args.accept);
  } catch (e) {
    if (!(e instanceof NotAcceptableError)) throw e;
    for (const id of e.ids)
      io.line(`${id} can't be accepted: closed, unknown here, or closed by this run`);
    io.line(
      "close-sign-in: refused: --accept is only for accounts that stay open; nothing was done",
    );
    return 2;
  }
  const { accounts, blocked, closable, objectors, stillOpen } = report;
  for (const { id, state, accepted } of stillOpen)
    if (args.commit || (state !== "open" && state !== "team"))
      io.line(`${id} still open: ${state}${accepted ? ", accepted" : ""}`);
  if (objectors > 0)
    io.line(`said no to the move, not on a team: ${String(objectors)}, left as they are`);
  const accepted = stillOpen.filter((s) => s.accepted).length;
  io.line(
    args.commit
      ? `close-sign-in: blocked ${String(blocked)} of ${String(accounts)}, still open ${String(stillOpen.length)}, accepted ${String(accepted)}`
      : `close-sign-in: dry run, would block ${String(closable)} of ${String(accounts)}`,
  );
  return accepted === stillOpen.length ? 0 : 1;
}

/** Errors whose message is written to be printed. */
const isPlain = (e: unknown): e is Error =>
  e instanceof MovedListError || e instanceof ArchiveError || e instanceof ImportRefused;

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
  const args = shopMoveArgs(argv);
  if ("error" in args) {
    io.line(`shop-move: ${args.error}`);
    return 2;
  }
  const commit = args.command === "import" ? args.expect !== null : "commit" in args && args.commit;
  const refusal = shopMoveRefusal({ command: args.command, commit }, env);
  if (refusal) {
    io.line(`shop-move: ${refusal}`);
    return 2;
  }
  try {
    await prepare();
    switch (args.command) {
      case "export":
        return await runExport(args, env, io);
      case "import":
        return await runImport(args, env, io);
      case "clean-files":
        return await runCleanFiles(args, io);
      case "reconcile":
        return await runReconcile(args, io);
      case "close-sign-in":
        return await runCloseSignIn(args, io);
    }
  } catch (e) {
    if (e instanceof MoveRefused) {
      for (const { kind, id } of e.refusals) io.line(`${id} ${REFUSALS[kind]}`);
      io.line(`shop-move: ${e.message}; nothing was changed`);
    } else if (isPlain(e)) io.line(`shop-move: failed: ${e.message}`);
    else io.line(`shop-move: failed: ${errorSummary(e)}`);
    return 1;
  }
}
