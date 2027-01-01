/**
 * Restores an environment's database onto a rebuilt host (P5-12 step K; RUNBOOK §14): the WAL archive in R2,
 * decrypted on this laptop, straight into the Compose Postgres volume the next `moz-deploy release` starts on.
 *
 *   export R2_RESTORE_ENDPOINT=… R2_RESTORE_ACCESS_KEY_ID=… R2_RESTORE_SECRET_ACCESS_KEY=…   # read-only token
 *   pbpaste | pnpm exec tsx scripts/restore-host.ts --ssh <user>@<host> --env staging|production --key-file - \
 *     --target-time <ISO with zone>|latest [--ssh-config <file>] [--infra <dir on the host>] [--disk-encrypted]
 *
 * The host needs harden.sh and `moz-deploy init-env <env>` done, no release yet, and this commit's infra/ copied to
 * ~/moz-infra (harden.sh was run from there). `latest` replays everything archived (the host is lost);
 * a time stops there (data was damaged at a known moment). The work is `backup:verify --wal`'s own (backup-pitr.ts:
 * same object checks, same pinned key, same checks.sql); only its `docker` runs on the host, over SSH, and the
 * data directory is kept. The private key stays on the laptop. An existing volume is refused.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type PitrOptions, type PitrResult, type PitrTarget, verifyPitr } from "./backup-pitr";
import { diskIsEncrypted, restoreSource } from "./backup-verify";
import { isDirectRun } from "../src/lib/is-direct-run";
import { parseZonedTime } from "../src/lib/zoned-time";
import type { BackupEnv } from "./lib/backup-common";

export interface SshHost {
  /** `user@host`, or a Host from `config`. */
  dest: string;
  config?: string | undefined;
}

const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** The host's own ssh words: one shared connection (ufw limits new ones to 6 in 30 s; RUNBOOK §4). */
export const sshArgs = (h: SshHost, socket: string): string[] => [
  ...(h.config ? ["-F", h.config] : []),
  ...["-o", "BatchMode=yes", "-o", "ControlMaster=auto", "-o", `ControlPath=${socket}`],
  ...["-o", "ControlPersist=120", h.dest],
];

/**
 * A `docker` that runs on the host: every argument is quoted for the remote shell, and stdin is passed on only for
 * `-i` (anything else would swallow the caller's).
 */
export const dockerShim = (h: SshHost, socket: string): string => `#!/bin/bash
q=() stdin=-n
for a in "$@"; do
  [[ $a == -i ]] && stdin=
  q+=("$(printf %q "$a")")
done
exec ssh $stdin ${sshArgs(h, socket).map(quote).join(" ")} "sudo -n docker \${q[*]}"
`;

/** Runs `body` with the host's Docker as the `docker` on PATH. */
export async function withHostDocker<T>(h: SshHost, body: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), "moz-rh-"));
  const socket = path.join(dir, "cm");
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), dockerShim(h, socket));
  chmodSync(path.join(bin, "docker"), 0o700);
  const before = process.env.PATH ?? "";
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    return await body();
  } finally {
    process.env.PATH = before;
    spawnSync("ssh", ["-o", `ControlPath=${socket}`, "-O", "exit", h.dest], { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * infra/postgres's image name as moz-deploy's `pg_image` computes it (LC_ALL=C: the hash depends on the sort order),
 * so the release finds the image already there. Bash, run in that directory.
 */
export const PG_TAG = `export LC_ALL=C
tag=moz-postgres:$(find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)`;

const BUILD_PG = (infra: string) => `set -euo pipefail
cd ${quote(infra)}/postgres
${PG_TAG}
sudo -n docker image inspect "$tag" >/dev/null 2>&1 || sudo -n docker build --platform linux/amd64 -q -t "$tag" . >/dev/null
echo "$tag"`;

export function hostPostgresImage(h: SshHost, infra: string): string {
  const r = spawnSync(
    "ssh",
    [...(h.config ? ["-F", h.config] : []), "-o", "BatchMode=yes", h.dest, "bash", "-s"],
    { input: BUILD_PG(infra), encoding: "utf8", timeout: 20 * 60_000 },
  );
  const tag = r.stdout.trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !/^moz-postgres:[0-9a-f]{16}$/.test(tag))
    throw new Error(`could not build the Postgres image on the host: ${r.stderr.trim().split("\n").at(-1) ?? ""}`); // prettier-ignore
  return tag;
}

export function restoreHost(
  h: SshHost,
  o: Omit<PitrOptions, "intoVolume" | "image"> & { infra: string },
): Promise<PitrResult> {
  const image = hostPostgresImage(h, o.infra);
  return withHostDocker(h, () => verifyPitr({ ...o, image, intoVolume: true }));
}

export interface RestoreArgs {
  host: SshHost;
  env: BackupEnv;
  keyFile: string;
  target: PitrTarget;
  infra: string;
  diskEncrypted: boolean;
}

export function parseRestoreArgs(argv: string[], now: Date = new Date()): RestoreArgs {
  const got = new Map<string, string>();
  let diskEncrypted = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--disk-encrypted") {
      diskEncrypted = true;
      continue;
    }
    if (!["--ssh", "--ssh-config", "--env", "--key-file", "--target-time", "--infra"].includes(arg))
      throw new Error(`unknown argument ${arg}`);
    const value = argv[++i];
    if (!value) throw new Error(`${arg} needs a value`);
    got.set(arg, value);
  }
  const need = (flag: string): string => {
    const value = got.get(flag);
    if (!value) throw new Error(`${flag} is required`);
    return value;
  };
  const dest = need("--ssh");
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]*$/.test(dest)) throw new Error("--ssh must be user@host");
  const env = need("--env");
  if (env !== "staging" && env !== "production")
    throw new Error("--env must be staging or production");
  const when = need("--target-time");
  let target: PitrTarget = "latest";
  if (when !== "latest") {
    const t = parseZonedTime("--target-time", when, now);
    if (!t.ok) throw new Error(t.error);
    target = t.at;
  }
  return {
    host: { dest, config: got.get("--ssh-config") },
    env,
    keyFile: need("--key-file"),
    target,
    infra: got.get("--infra") ?? "moz-infra",
    diskEncrypted,
  };
}

/** The last line of a restore that passed: the restore point (RUNBOOK §14 step 4 notes it). */
export function passLine(env: string, seconds: number, r: PitrResult): string {
  const point = r.noCommitSince
    ? `no commit in the archived WAL (see the warning above); restore point: the base backup's end, ${r.noCommitSince}`
    : `last commit restored: ${r.stoppedAt ?? "?"}`;
  return `PASS (${env}) in ${String(seconds)} s; ${point}. Now deploy.`;
}

async function main(): Promise<number> {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  let args: RestoreArgs;
  let source;
  try {
    args = parseRestoreArgs(process.argv.slice(2));
    if (args.env === "production" && !diskIsEncrypted() && !args.diskEncrypted)
      throw new Error("--env production decrypts customer data: this disk is not shown as encrypted (see backup:verify)"); // prettier-ignore
    source = restoreSource(
      readFileSync(path.join(repoRoot, "infra", "host", "moz-backup"), "utf8"),
      args.env,
      process.env,
    );
  } catch (e) {
    console.error(`restore-host: ${(e as Error).message}`);
    return 64;
  }
  const say = (line: string) => process.stdout.write(`restore-host: ${line}\n`);
  const started = Date.now();
  const r = await restoreHost(args.host, { ...args, ...source, repoRoot, log: say });
  for (const line of r.checks) say(line);
  if (!r.ok) {
    console.error(`restore-host: FAIL (${args.env}): ${r.error ?? "unknown"}`);
    return 1;
  }
  say(passLine(args.env, Math.round((Date.now() - started) / 1000), r));
  return 0;
}

if (isDirectRun(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(`restore-host: ${(e as Error).message}`);
      process.exit(1);
    },
  );
}
