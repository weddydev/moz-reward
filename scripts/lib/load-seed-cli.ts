/**
 * The load-seed CLI's pure parts (P2-16 step H): its gate and the token file writer. No server imports, so unit
 * tests load them without a database.
 */
import {
  closeSync,
  constants,
  fchmodSync,
  lstatSync,
  openSync,
  unlinkSync,
  writeSync,
} from "node:fs";

/** Why the CLI must not run here, or null: staging only, and only with `LOAD_SEED_ALLOWED=1` (DECISIONS "P2-16 H"). */
export function loadSeedRefusal(
  appEnv: string | undefined,
  flag: string | undefined,
): string | null {
  if (appEnv !== "staging") return `APP_ENV is ${appEnv ?? "unset"}, not staging`;
  if (flag !== "1") return "LOAD_SEED_ALLOWED is not 1";
  return null;
}

/**
 * Writes the token file owner-only (0600) from its first byte. An earlier token file (a regular file) is replaced;
 * anything else at the path (a symlink, a directory, a device) is refused and left alone, and the open itself
 * never follows a link (O_EXCL | O_NOFOLLOW), so a link planted in between fails too.
 */
export function writeSecretFile(path: string, content: string): void {
  let existing: ReturnType<typeof lstatSync> | undefined;
  try {
    existing = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (existing) {
    if (!existing.isFile()) throw new Error("the --out path exists and is not a regular file");
    unlinkSync(path);
  }
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
}

export type LoadSeedArgs =
  | { command: "seed" }
  | { command: "seed"; fanout: number }
  | { command: "remove" }
  | { command: "fanout" }
  | { command: "offers" }
  | { command: "sessions"; out: string; customers: number };

/** The fan-out shop's size cap (`LOAD_FANOUT_MAX` in src/server/db/load-seed.ts; this file has no server imports). */
const FANOUT_MAX = 10_000;

/**
 * `seed [--fanout 1-10000]` | `fanout` | `offers` | `remove` | `sessions --out <file> [--customers 1-5000]` (default 1,000: the
 * launch-tier SSE count). `seed --fanout <n>` seeds only the fan-out shop with n members (P3-14 criterion 4);
 * `offers` sends the scan shop's load offers after `seed` (P3-14 step K, criterion 3).
 */
export function loadSeedArgs(argv: readonly string[]): LoadSeedArgs | { error: string } {
  const [command, ...rest] = argv;
  const usage =
    "usage: load-seed seed [--fanout 1-10000] | fanout | offers | sessions --out <file> [--customers 1-5000] | remove";
  if (command === "remove" || command === "fanout" || command === "offers") {
    return rest.length === 0 ? { command } : { error: usage };
  }
  if (command === "seed") {
    if (rest.length === 0) return { command };
    const [flag, value, ...more] = rest;
    if (
      flag !== "--fanout" ||
      value === undefined ||
      more.length > 0 ||
      !/^[1-9]\d{0,4}$/.test(value)
    )
      return { error: usage };
    const fanout = Number(value);
    return fanout <= FANOUT_MAX ? { command, fanout } : { error: usage };
  }
  if (command !== "sessions") return { error: usage };
  let out: string | undefined;
  let customers = 1_000;
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) return { error: usage };
    if (flag === "--out") out = value;
    else if (flag === "--customers" && /^\d{1,4}$/.test(value)) customers = Number(value);
    else return { error: usage };
  }
  if (out === undefined || customers < 1 || customers > 5_000) return { error: usage };
  return { command, out, customers };
}
