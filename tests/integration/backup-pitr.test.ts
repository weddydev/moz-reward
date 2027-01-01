import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BASE_SLACK_MS,
  MAX_SENTINELS,
  tarHeader,
  verifyPitr,
  type PitrOptions,
} from "../../scripts/backup-pitr";
import { gpgPath } from "../../scripts/lib/backup-common";
import { templateName } from "../support/db";

/**
 * P0-15 D3b (AC4), end to end: a cluster of the staging/production Postgres image with the real app schema
 * (bootstrap.sql roles + the migrated template) archives WAL and a base backup through moz-walg into a versioned
 * MinIO bucket as a list+write user, encrypted to an ephemeral key. Rows A are written, the time noted, rows B
 * written. `backup:verify --wal --target-time` with a list+read user then restores to that time in a scratch
 * container with no network: A is there, B is not, checks.sql passes. Also: an overwritten WAL object (its oldest
 * version is used), a plaintext data object, a target before any base backup, a target the WAL doesn't reach, the
 * wrong private key; nothing is left behind.
 *
 * Needs Docker (MinIO and the dev Postgres from `pnpm services:up`; the image is linux/amd64) and gpg.
 */
const root = path.resolve(import.meta.dirname, "..", "..");
const MINIO = "moz-rewards-minio-1";
const DEV_PG = "moz-rewards-postgres-1";
const NET = "moz-rewards_default";
const IMAGE = "moz-postgres:walg-test";
const PG = `moz-pitr-src-${String(process.pid)}`;
const BUCKET = "moz-pitr-test";
const WRITER = { id: "pitrwrite01", secret: "pitr-write-secret-not-real-01" };
const READER = { accessKeyId: "pitrread01", secretAccessKey: "pitr-read-secret-not-real-01" };
const T = mkdtempSync(path.join(tmpdir(), "moz-pitr-e2e-"));
const CONF = path.join(T, "conf");
const LEVER_DIR = path.join(T, "lever");
const GNUPG = path.join(T, "g");
const OTHER = path.join(T, "other");
let FPR = "";
let beforeBase = new Date(0);
let target = new Date(0);
let startSegment = "";
/**
 * The base backup's name (`base_<start segment>`), read from its stop sentinel in the bucket. Not guessed from
 * `pg_current_wal_lsn()` before `backup-push`: with `archive_timeout=60` a WAL switch can land in between on a
 * slow or busy machine, and a tampered partition in a wrongly named folder is (rightly) never read, so the
 * flipped-byte case passed restore and failed the test (gate 21 Nov, full integration run).
 */
let baseName = "";

function sh(cmd: string, args: string[], input?: string | Buffer): SpawnSyncReturns<Buffer> {
  return spawnSync(cmd, args, { input, maxBuffer: 256 * 1024 * 1024 });
}
function must(cmd: string, args: string[], input?: string | Buffer): Buffer {
  const r = sh(cmd, args, input);
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr.toString().slice(0, 600)}`);
  }
  return r.stdout;
}
const mc = (command: string, input?: string | Buffer): Buffer =>
  must("docker", ["exec", "-i", MINIO, "sh", "-c", `export MC_CONFIG_DIR=/tmp/.mc-pitr-test MC_HOST_local=http://moz:moz-minio-local@127.0.0.1:9000; ${command}`], input); // prettier-ignore
const psql = (sql: string, db = "postgres"): string =>
  must("docker", ["exec", "-u", "postgres", PG, "psql", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql]).toString().trim(); // prettier-ignore
const genKey = (home: string, uid: string): string => {
  mkdirSync(home, { mode: 0o700 });
  must("gpg", ["--homedir", gpgPath(home), "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-gen-key", uid, "default", "default", "never"]); // prettier-ignore
  return /^fpr:+([0-9A-F]{40}):/m.exec(must("gpg", ["--homedir", gpgPath(home), "--with-colons", "--list-keys"]).toString())?.[1] ?? ""; // prettier-ignore
};
const exportSecret = (home: string, fpr: string, file: string) => {
  writeFileSync(file, must("gpg", ["--homedir", gpgPath(home), "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--armor", "--export-secret-keys", fpr])); // prettier-ignore
};
const encrypt = (plain: Buffer, extra: string[] = []): Buffer =>
  must("gpg", ["--homedir", gpgPath(GNUPG), "--batch", "--trust-model", "always", "--compress-algo", "none", ...extra, "--recipient", FPR, "--encrypt", "--output", "-"], plain); // prettier-ignore
/** Valid ciphertext with one byte flipped inside the encrypted body: only the integrity check can catch it. */
const tampered = (): Buffer => {
  const c = encrypt(Buffer.concat([Buffer.from("28b52ffd", "hex"), randomBytes(8192)]));
  c[c.length - 100] = (c[c.length - 100] ?? 0) ^ 0x01;
  return c;
};

/** A new-format OpenPGP packet (RFC 4880 §4.2.2). */
const packet = (tag: number, body: Buffer): Buffer => {
  const n = body.length;
  const len =
    n < 192 ? Buffer.from([n])
    : n < 8384 ? Buffer.from([((n - 192) >> 8) + 192, (n - 192) & 0xff])
    : Buffer.concat([Buffer.from([0xff]), Buffer.from([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])]);
  return Buffer.concat([Buffer.from([0xc0 | tag]), len, body]);
}; // prettier-ignore
/** The first packet of an OpenPGP message, header included (old or new format; no partial lengths). */
const firstPacket = (b: Buffer): { tag: number; bytes: Buffer } => {
  const h = b[0] ?? 0;
  if (h & 0x40) {
    const l0 = b[1] ?? 0;
    const end = l0 < 192 ? 2 + l0 : l0 < 224 ? 3 + ((l0 - 192) << 8) + (b[2] ?? 0) + 192 : 6 + b.readUInt32BE(2);
    return { tag: h & 0x3f, bytes: b.subarray(0, end) };
  }
  const n = [1, 2, 4][h & 3] ?? 1;
  const len = n === 1 ? (b[1] ?? 0) : n === 2 ? b.readUInt16BE(1) : b.readUInt32BE(1);
  return { tag: (h >> 2) & 0x0f, bytes: b.subarray(0, 1 + n + len) };
}; // prettier-ignore
const CFB: Record<string, string> = { "7": "aes-128-cfb", "8": "aes-192-cfb", "9": "aes-256-cfb" };
/**
 * A message with no integrity protection at all: gpg's own session-key packet (PKESK, tag 1) followed by a
 * hand-built Symmetrically Encrypted Data packet (tag 9, RFC 4880 §5.7: OpenPGP CFB with the resync step, §13.9)
 * around a binary literal packet. gpg ≥ 2.5 writes AEAD even with `--rfc2440` once the key advertises it, so the
 * fixture can't come from gpg itself; built this way it is the same on every gpg (C-53).
 */
const unprotected = (plain: Buffer): Buffer => {
  const whole = encrypt(Buffer.from("x"));
  const pkesk = firstPacket(whole);
  if (pkesk.tag !== 1) throw new Error(`expected a PKESK packet first, got tag ${pkesk.tag}`);
  const shown = sh("gpg", ["--homedir", gpgPath(GNUPG), "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--show-session-key", "--decrypt", "--output", "-"], whole).stderr.toString(); // prettier-ignore
  const [, algo = "", hex = ""] = /session key: '(\d+)(?:\.\d+)?:([0-9A-F]+)'/i.exec(shown) ?? [];
  const cipher = CFB[algo];
  if (!cipher) throw new Error(`no AES session key in gpg's output: ${shown.slice(0, 300)}`);
  const key = Buffer.from(hex, "hex");
  const literal = packet(11, Buffer.concat([Buffer.from([0x62, 0]), Buffer.alloc(4), plain]));
  const prefix = randomBytes(16);
  const head = createCipheriv(cipher, key, Buffer.alloc(16)).update(Buffer.concat([prefix, prefix.subarray(14)]));
  const body = createCipheriv(cipher, key, head.subarray(2, 18)).update(literal);
  return Buffer.concat([pkesk.bytes, packet(9, Buffer.concat([head, body]))]);
}; // prettier-ignore

async function until(check: () => boolean, what: string, ms = 120_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Switches to a new segment and waits until the old one is in the archive. */
async function archiveNow(): Promise<void> {
  const current = psql("SELECT pg_walfile_name(pg_current_wal_lsn())");
  psql("SELECT pg_switch_wal()");
  await until(
    () => psql("SELECT coalesce(last_archived_wal, '') FROM pg_stat_archiver") >= current,
    `segment ${current} to be archived`,
  );
}

const admin = new S3Client({
  endpoint: "http://127.0.0.1:9000",
  region: "us-east-1",
  forcePathStyle: true,
  credentials: { accessKeyId: "moz", secretAccessKey: "moz-minio-local" },
});
const put = (key: string, body: Buffer | string) =>
  admin.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }));
/** Removes every version of every object whose key starts with `prefix`. */
async function purge(prefix: string): Promise<void> {
  const page = await admin.send(new ListObjectVersionsCommand({ Bucket: BUCKET, Prefix: prefix }));
  for (const o of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])])
    await admin.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: o.Key, VersionId: o.VersionId })); // prettier-ignore
}
const workDirs = () => readdirSync(tmpdir()).filter((f) => f.startsWith("moz-backup-pitr-"));
const containerGone = () =>
  must("docker", ["ps", "-aq", "--filter", "name=^moz-verify-staging-pitr$"]).toString().trim() === ""; // prettier-ignore
const opts = (over: Partial<PitrOptions> = {}): PitrOptions => ({
  env: "staging",
  keyFile: path.join(T, "secret.asc"),
  credentials: READER,
  constants: {
    endpoint: "http://127.0.0.1:9000",
    region: "us-east-1",
    bucket: BUCKET,
    fingerprint: FPR,
    // B2's versioned listing (the oldest version of each key); R2's plain listing is unit-tested (listWalObjects).
    versioned: true,
  },
  image: IMAGE,
  repoRoot: root,
  target,
  readySeconds: 300,
  ...over,
});

beforeAll(async () => {
  must("docker", ["build", "--platform", "linux/amd64", "-q", "-t", IMAGE, path.join(root, "infra", "postgres")]); // prettier-ignore
  FPR = genKey(GNUPG, "Pitr Test <pitr-test@example.invalid>");
  exportSecret(GNUPG, FPR, path.join(T, "secret.asc"));
  exportSecret(OTHER, genKey(OTHER, "Other <other@example.invalid>"), path.join(T, "other.asc"));

  mkdirSync(CONF, { mode: 0o755 });
  mkdirSync(LEVER_DIR, { mode: 0o755 });
  chmodSync(CONF, 0o755);
  chmodSync(LEVER_DIR, 0o755);
  writeFileSync(path.join(CONF, "public.asc"), must("gpg", ["--homedir", gpgPath(GNUPG), "--armor", "--export", FPR]), { mode: 0o644 }); // prettier-ignore
  writeFileSync(path.join(CONF, "fingerprint"), `${FPR}\n`, { mode: 0o644 });
  writeFileSync(
    path.join(CONF, "walg.env"),
    [
      `AWS_ACCESS_KEY_ID='${WRITER.id}'`,
      `AWS_SECRET_ACCESS_KEY='${WRITER.secret}'`,
      "AWS_ENDPOINT='http://minio:9000'",
      "AWS_REGION='us-east-1'",
      "AWS_S3_FORCE_PATH_STYLE='true'",
      `WALG_S3_PREFIX='s3://${BUCKET}/staging/wal'`,
      "",
    ].join("\n"),
    { mode: 0o644 },
  );

  // A versioned bucket like B2; the host key may list and write, the restore key list and read (all versions).
  const policy = (name: string, actions: string[]) =>
    JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        { Effect: "Allow", Action: ["s3:ListBucket", "s3:ListBucketVersions"], Resource: [`arn:aws:s3:::${BUCKET}`] },
        { Effect: "Allow", Action: actions, Resource: [`arn:aws:s3:::${BUCKET}/*`] },
      ],
      Id: name,
    }); // prettier-ignore
  mc(`{ mc rb --force local/${BUCKET} >/dev/null 2>&1; true; } && mc mb local/${BUCKET} >/dev/null && mc version enable local/${BUCKET} >/dev/null`); // prettier-ignore
  for (const [name, user, secret, actions] of [
    ["pitr-write", WRITER.id, WRITER.secret, ["s3:PutObject"]],
    [
      "pitr-read",
      READER.accessKeyId,
      READER.secretAccessKey,
      ["s3:GetObject", "s3:GetObjectVersion"],
    ],
  ] as const) {
    mc(
      `cat > /tmp/${name}.json && mc admin user add local ${user} ${secret} >/dev/null &&
       mc admin policy create local ${name} /tmp/${name}.json >/dev/null &&
       { mc admin policy attach local ${name} --user ${user} >/dev/null 2>&1 || true; }`,
      policy(name, [...actions]),
    );
  }

  sh("docker", ["rm", "-f", PG]);
  must("docker", [
    "run", "-d", "--name", PG, "--platform", "linux/amd64", "--network", NET, "--user", "999:999",
    "--read-only", "--tmpfs", "/var/run/postgresql:uid=999,gid=999,mode=0775", "--tmpfs", "/tmp:mode=1777",
    "--tmpfs", "/var/lib/postgresql/data:uid=999,gid=999,mode=0700",
    "-v", `${CONF}:/run/moz/walg:ro`, "-v", `${LEVER_DIR}:/run/moz/backup-lever:ro`,
    "-e", "POSTGRES_PASSWORD=not-used", IMAGE,
    "postgres", "-c", "archive_mode=on", "-c", "archive_timeout=60",
    "-c", "archive_command=/usr/local/bin/moz-walg wal-push %p",
  ]); // prettier-ignore
  await until(() => {
    const r = sh("docker", ["logs", PG]);
    return (r.stdout.toString() + r.stderr.toString()).includes("PostgreSQL init process complete") &&
      sh("docker", ["exec", PG, "pg_isready", "-q"]).status === 0;
  }, "Postgres to start", 180_000); // prettier-ignore

  // The real roles, then the migrated app schema (owned in dev by the local superuser "moz").
  const header = ["app", "auth", "worker"]
    .map((r) => `\\set ${r}_password 'pitr-test-${r}'`)
    .join("\n");
  must("docker", ["exec", "-i", "-u", "postgres", PG, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"],
    `${header}\n\\set with_umami off\n${readFileSync(path.join(root, "infra", "postgres", "bootstrap.sql"), "utf8")}`); // prettier-ignore
  psql("CREATE ROLE moz NOLOGIN");
  const dump = must("docker", [
    "exec",
    DEV_PG,
    "pg_dump",
    "-Fc",
    "-U",
    "moz",
    "-d",
    templateName(),
  ]);
  must("docker", ["exec", "-i", "-u", "postgres", PG, "pg_restore", "--exit-on-error", "-d", "moz"], dump); // prettier-ignore

  beforeBase = new Date(Date.now() - 1000);
  await archiveNow();
  const base = sh("docker", [
    "exec",
    "-u",
    "postgres",
    PG,
    "/usr/local/bin/moz-walg",
    "backup-push",
  ]);
  if (base.status !== 0) throw new Error(`backup-push: ${base.stderr.toString().slice(-600)}`);
  const sentinels = mc(`mc ls --recursive local/${BUCKET}/staging/wal/basebackups_005/`)
    .toString()
    .split("\n")
    .map((l) => /(base_[0-9A-F]{24})_backup_stop_sentinel\.json\s*$/.exec(l.trim())?.[1])
    .filter((n): n is string => n !== undefined);
  if (sentinels.length !== 1)
    throw new Error(`expected one base backup, found ${String(sentinels.length)}`);
  baseName = sentinels[0] ?? "";
  startSegment = psql("SELECT pg_walfile_name(pg_current_wal_lsn())");

  psql("CREATE TABLE pitr_probe (v text NOT NULL)");
  psql("INSERT INTO pitr_probe VALUES ('A')");
  await pause(1500);
  target = new Date(Date.now());
  await pause(1500);
  psql("INSERT INTO pitr_probe VALUES ('B')");
  await archiveNow();
}, 900_000);

afterAll(() => {
  sh("docker", ["rm", "-f", PG]);
  sh("gpgconf", ["--homedir", gpgPath(GNUPG), "--kill", "all"]);
  sh("gpgconf", ["--homedir", gpgPath(OTHER), "--kill", "all"]);
  rmSync(T, { recursive: true, force: true });
});

describe("[P0-15] backup:verify --wal: point-in-time restore from the WAL archive (MinIO, real wal-g)", () => {
  it("[P0-15] the archive holds wal-g's fixed set of base backup files, only JSON in clear", () => {
    const keys = mc(`mc ls --recursive local/${BUCKET}/staging/wal/basebackups_005/`).toString().split("\n")
      .map((l) => l.trim().split(/\s+/).pop() ?? "").filter((k) => k !== ""); // prettier-ignore
    const base = keys.find((k) => k.endsWith("_backup_stop_sentinel.json"))?.replace("_backup_stop_sentinel.json", ""); // prettier-ignore
    expect(keys.map((k) => k.replace(base ?? "?", "<base>")).sort()).toEqual([
      "<base>/files_metadata.json",
      "<base>/metadata.json",
      "<base>/tar_partitions/backup_label.tar.zst",
      "<base>/tar_partitions/part_001.tar.zst",
      "<base>/tar_partitions/pg_control.tar.zst",
      "<base>_backup_stop_sentinel.json",
    ]);
  });

  it("[P5-12] wal-g uploads the stop sentinel last, and lists its data partitions in files_metadata.json", async () => {
    const prefix = `staging/wal/basebackups_005/${baseName}`;
    const { Contents = [] } = await admin.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix }),
    );
    const uploaded = (o: { LastModified?: Date | undefined } | undefined) => o?.LastModified?.getTime() ?? NaN; // prettier-ignore
    const sentinel = uploaded(Contents.find((o) => o.Key?.endsWith("_stop_sentinel.json")));
    const rest = Contents.filter((o) => o.Key?.startsWith(`${prefix}/`));
    expect(rest).toHaveLength(5);
    for (const o of rest) expect(uploaded(o), o.Key).toBeLessThanOrEqual(sentinel);
    const meta = JSON.parse(mc(`mc cat local/${BUCKET}/${prefix}/files_metadata.json`).toString()) as { TarFileSets: Record<string, string[]> }; // prettier-ignore
    expect(Object.keys(meta.TarFileSets).filter((k) => k !== "pg_control.tar.zst").sort()).toEqual(["backup_label.tar.zst", "part_001.tar.zst"]); // prettier-ignore
  });

  it("[P0-15] restores to the target time: rows before it are there, rows after are not, every check passes; an overwrite is ignored; nothing is left behind", async () => {
    // A second, later version of a segment recovery needs (what a leaked write key could upload).
    await admin.send(new PutObjectCommand({ Bucket: BUCKET, Key: `staging/wal/wal_005/${startSegment}.zst`, Body: encrypt(Buffer.from("not wal")) })); // prettier-ignore
    const before = new Set(workDirs());
    const lines: string[] = [];
    const result = await verifyPitr(
      opts({ log: (l) => lines.push(l), testQuery: { db: "postgres", sql: "SELECT string_agg(v, ',' ORDER BY v) FROM pitr_probe" } }),
    ); // prettier-ignore
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.testOutput).toBe("A");
    expect(new Date(result.stoppedAt ?? 0).getTime()).toBeGreaterThan(target.getTime());
    expect(result.checks[0]).toMatch(
      /^pitr\|pass\|base base_[0-9A-F]{24} \+ \d+ WAL files replayed to /,
    );
    expect(result.checks.some((l) => /^migrations\|pass\|\d+ applied$/.test(l))).toBe(true);
    expect(result.checks.some((l) => l.startsWith("rls|pass|"))).toBe(true);
    expect(result.checks.at(-1)).toMatch(/^all\|pass\|/);
    expect(
      lines.some((l) => /have more than one version: the oldest of each is used$/.test(l)),
    ).toBe(true);
    expect(lines.some((l) => l.endsWith("every data object is OpenPGP ciphertext"))).toBe(true);
    expect(containerGone()).toBe(true);
    // No new work dir (a set difference: the run may also remove an earlier killed run's leftovers, KI-213).
    expect(workDirs().filter((d) => !before.has(d))).toEqual([]);
  }, 600_000);

  it("[P5-12] objects added later with the host's token (junk and a partition in the base backup's folder, a flood of sentinels) don't stop a restore to a time before them", async () => {
    const dir = `staging/wal/basebackups_005/${baseName}`;
    const flood = "staging/wal/basebackups_005/base_00000001EEEE";
    await pause(BASE_SLACK_MS + 1_000);
    try {
      await put(`${dir}/junk.bin`, "x");
      await put(`${dir}/tar_partitions/part_999.tar.zst`, tampered());
      const claims = JSON.stringify({ FinishTime: new Date(target.getTime() - 500).toISOString() });
      for (let i = 0; i < MAX_SENTINELS; i++)
        await put(`${flood}${String(i).padStart(12, "0")}_backup_stop_sentinel.json`, claims);
      const lines: string[] = [];
      const result = await verifyPitr(opts({ log: (l) => lines.push(l), testQuery: { db: "postgres", sql: "SELECT string_agg(v, ',' ORDER BY v) FROM pitr_probe" } })); // prettier-ignore
      expect(result.error).toBeUndefined();
      expect(result.testOutput).toBe("A");
      expect(result.checks[0]).toContain(baseName);
      expect(lines.join("\n")).toMatch(/WARNING: 2 objects were added to base backup base_[0-9A-F]{24} after it finished/); // prettier-ignore
    } finally {
      await purge(`${dir}/junk.bin`);
      await purge(`${dir}/tar_partitions/part_999.tar.zst`);
      await purge(flood);
    }
  }, 600_000);

  it("[P5-12] replays to the end of the archive for a lost host, into the environment's volume, and leaves a cluster that starts on its own", async () => {
    const volume = "moz-staging_pgdata";
    sh("docker", ["volume", "rm", volume]);
    try {
      const result = await verifyPitr(
        opts({ target: "latest", intoVolume: true, testQuery: { db: "postgres", sql: "SELECT string_agg(v, ',' ORDER BY v) FROM pitr_probe" } }),
      ); // prettier-ignore
      expect(result.error).toBeUndefined();
      expect(result.testOutput).toBe("A,B");
      expect(result.checks[0]).toMatch(/ replayed to the end of the archive; last commit at /);
      expect(new Date(result.stoppedAt ?? 0).getTime()).toBeGreaterThan(target.getTime());
      expect(containerGone()).toBe(true);
      // What moz-deploy's Compose Postgres does next: the image's own entrypoint on that volume, no initdb.
      const started = `moz-pitr-restored-${String(process.pid)}`;
      try {
        must("docker", ["run", "-d", "--name", started, "--platform", "linux/amd64", "--network", "none", "--user", "999:999", "-v", `${volume}:/var/lib/postgresql/data`, "-e", "POSTGRES_PASSWORD=not-used", IMAGE]); // prettier-ignore
        await until(() => sh("docker", ["exec", started, "pg_isready", "-q"]).status === 0, "the restored cluster to start"); // prettier-ignore
        expect(must("docker", ["exec", "-u", "postgres", started, "psql", "-X", "-A", "-t", "-d", "postgres", "-c", "SELECT string_agg(v, ',' ORDER BY v) || ' ' || pg_is_in_recovery() FROM pitr_probe"]).toString().trim()).toBe("A,B false"); // prettier-ignore
      } finally {
        sh("docker", ["rm", "-f", started]);
      }
      // A second restore never touches a volume that is already there.
      const again = await verifyPitr(opts({ intoVolume: true }));
      expect(again.error).toMatch(/^the volume moz-staging_pgdata already exists/);
      expect(sh("docker", ["volume", "inspect", volume]).status).toBe(0);
    } finally {
      sh("docker", ["volume", "rm", volume]);
    }
  }, 900_000);

  it("[P5-12] a failed restore into the volume leaves no volume behind", async () => {
    const result = await verifyPitr(opts({ intoVolume: true, keyFile: path.join(T, "secret.asc"), target: new Date() })); // prettier-ignore
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^the archived WAL ends before /);
    expect(sh("docker", ["volume", "inspect", "moz-staging_pgdata"]).status).not.toBe(0);
  }, 600_000);

  it("[P0-15] fails when no base backup finished before the target", async () => {
    const result = await verifyPitr(opts({ target: beforeBase }));
    expect(result.error).toBe(
      `no base backup under staging/wal/ finished before ${beforeBase.toISOString()}`,
    );
  }, 120_000);

  it("[P0-15] fails when the archived WAL ends before the target", async () => {
    psql("SELECT 1"); // nothing after this is committed or archived
    const result = await verifyPitr(opts({ target: new Date() }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^the archived WAL ends before /);
    expect(containerGone()).toBe(true);
  }, 600_000);

  it("[P0-15] fails when the private key is not the pinned backup key", async () => {
    const result = await verifyPitr(opts({ keyFile: path.join(T, "other.asc") }));
    expect(result.error).toBe(`the private key is not the backup key ${FPR}`);
  }, 300_000);

  it("[P0-15] fails on a WAL object with a flipped byte (the plaintext gpg already wrote is never used)", async () => {
    const key = `staging/wal/wal_005/${startSegment.slice(0, 8)}00000000000000F1.zst`;
    await put(key, tampered());
    try {
      const result = await verifyPitr(opts());
      expect(result.ok).toBe(false);
      expect(result.error).toBe(`gpg could not decrypt ${key}`);
      expect(containerGone()).toBe(true);
    } finally {
      await purge(key);
    }
  }, 300_000);

  // Forged copies of the base backup in a folder of their own, each finished by its sentinel, so nothing in them is
  // "added later": what is wrong inside must still fail the run.
  it.each([
    ["a partition with a flipped byte", "tampered", /^gpg could not decrypt staging\/wal\/\d+-20261224T180000Z\/.*\/part_001\.tar\.zst$/],
    ["a partition missing that wal-g listed", "unlisted", /has no part_002\.tar\.zst, which its files_metadata\.json lists$/],
  ])("[P0-15] fails on a base backup with %s", async (_what, how, error) => {
    const id = psql("SELECT system_identifier FROM pg_control_system()");
    const copy = `staging/wal/${id}-20261224T180000Z/`;
    const from = `local/${BUCKET}/staging/wal`;
    const to = `local/${BUCKET}/${copy}`;
    const sentinel = `basebackups_005/${baseName}_backup_stop_sentinel.json`;
    const dir = `basebackups_005/${baseName}`;
    try {
      mc(`mc cp --recursive ${from}/${dir}/ ${to}${dir}/ >/dev/null && mc cp --recursive ${from}/wal_005/ ${to}wal_005/ >/dev/null`); // prettier-ignore
      if (how === "tampered") {
        await purge(`${copy}${dir}/tar_partitions/part_001.tar.zst`);
        await put(`${copy}${dir}/tar_partitions/part_001.tar.zst`, tampered());
      } else {
        const meta = JSON.parse(mc(`mc cat ${to}${dir}/files_metadata.json`).toString()) as { TarFileSets: Record<string, string[]> }; // prettier-ignore
        meta.TarFileSets["part_002.tar.zst"] = ["/base/1/1"];
        await purge(`${copy}${dir}/files_metadata.json`);
        await put(`${copy}${dir}/files_metadata.json`, JSON.stringify(meta));
      }
      mc(`mc cp ${from}/${sentinel} ${to}${sentinel} >/dev/null`);
      // A time, not "latest": the source still archives (archive_timeout=60), and "latest" refuses the copy as soon as
      // one newer segment lands in the original folder, before it reaches the fault under test.
      const result = await verifyPitr(opts({ target: new Date() }));
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(error);
      expect(containerGone()).toBe(true);
    } finally {
      await purge(copy);
    }
  }, 300_000); // prettier-ignore

  it("[P0-15] fails on a WAL object without integrity protection (the plaintext gpg already wrote is never used)", async () => {
    const key = `staging/wal/wal_005/${startSegment.slice(0, 8)}00000000000000F2.zst`;
    const body = unprotected(Buffer.from("28b52ffd00", "hex"));
    // The fixture really is unprotected: an old-style encrypted data packet, no MDC and no AEAD (C-53).
    const packets = sh("gpg", ["--homedir", gpgPath(GNUPG), "--list-packets"], body).stdout.toString();
    expect(packets).toMatch(/:encrypted data packet:/);
    expect(packets).not.toMatch(/aead|ocb|mdc_method/i);
    await admin.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }));
    try {
      const result = await verifyPitr(opts());
      expect(result.ok).toBe(false);
      expect(result.error).toBe(`gpg could not decrypt ${key}`);
      expect(containerGone()).toBe(true);
    } finally {
      mc(`mc rm --versions --force local/${BUCKET}/${key} >/dev/null`);
    }
  }, 300_000); // prettier-ignore

  it("[P0-15] fails on a WAL object stored in clear (encryption at rest broken)", async () => {
    const key = `staging/wal/wal_005/${startSegment.slice(0, 8)}00000000000000F0.zst`;
    await admin.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: Buffer.from("28b52ffd00", "hex") }),
    );
    try {
      const result = await verifyPitr(opts());
      expect(result.error).toBe(`${key} is not an OpenPGP message`);
    } finally {
      mc(`mc rm --versions --force local/${BUCKET}/${key} >/dev/null`);
    }
  }, 300_000);

  it("[P5-12] restores from the WAL folder of the newest wal-on; newer WAL elsewhere fails a proof to the latest; a folder of another cluster is refused", async () => {
    const id = psql("SELECT system_identifier FROM pg_control_system()");
    const folder = `${id}-20261224T190000Z`;
    const file = path.join(LEVER_DIR, "wal-folder");
    writeFileSync(file, `${folder}\n`, { mode: 0o644 });
    const base = sh("docker", ["exec", "-u", "postgres", PG, "/usr/local/bin/moz-walg", "backup-push"]); // prettier-ignore
    expect(base.status, base.stderr.toString().slice(-600)).toBe(0);
    psql("INSERT INTO pitr_probe VALUES ('C')");
    await archiveNow();
    const latest = opts({ target: "latest", testQuery: { db: "postgres", sql: "SELECT string_agg(v, ',' ORDER BY v) FROM pitr_probe" } }); // prettier-ignore
    const lines: string[] = [];
    const good = await verifyPitr({ ...latest, log: (l) => lines.push(l) });
    expect(good.error).toBeUndefined();
    expect(good.testOutput).toBe("A,B,C");
    expect(lines.join("\n")).toContain(` in staging/wal/${folder}/ (finished `);

    // The same objects under another cluster's name (newer uploads, so they are chosen): the restored id gives it away.
    const foreign = "7588269999999999999-20261224T200000Z";
    mc(`mc cp --recursive local/${BUCKET}/staging/wal/${folder}/ local/${BUCKET}/staging/wal/${foreign}/ >/dev/null`); // prettier-ignore
    try {
      const refused = await verifyPitr(latest);
      expect(refused.error).toMatch(/is not from the database cluster its folder staging\/wal\/7588269999999999999-/); // prettier-ignore
    } finally {
      mc(`mc rm --recursive --versions --force local/${BUCKET}/staging/wal/${foreign}/ >/dev/null`);
    }

    // The host's token copies the base backup and its first WAL files into a newer folder of the same cluster: by upload
    // time nothing is newer than the copy. A proof fails on it; a lost host is still restored, with the warning.
    psql("CREATE TABLE pitr_later ()");
    await archiveNow();
    const copy = `${id}-20261224T203000Z`;
    const at = (f: string) => `local/${BUCKET}/staging/wal/${f}`;
    // From the base backup's start segment (the folder also holds the one before it): that one, and the one with C.
    const start = /base_([0-9A-F]{24})/.exec(mc(`mc ls ${at(folder)}/basebackups_005/`).toString())?.[1] ?? ""; // prettier-ignore
    const segments = [...mc(`mc ls ${at(folder)}/wal_005/`).toString().matchAll(/ ([0-9A-F]{24})\.zst$/gm)].map((m) => m[1] ?? "").filter((s) => s >= start).sort(); // prettier-ignore
    const [first = "", second = ""] = segments;
    expect(first).toBe(start);
    expect(segments.length).toBeGreaterThan(2);
    const wal = [first, second].map((s) => `${at(folder)}/wal_005/${s}.zst`).join(" ");
    mc(`mc cp --recursive ${at(folder)}/basebackups_005/ ${at(copy)}/basebackups_005/ >/dev/null && mc cp ${wal} ${at(copy)}/wal_005/ >/dev/null`); // prettier-ignore
    const volume = "moz-staging_pgdata";
    sh("docker", ["volume", "rm", volume]);
    try {
      const proof = await verifyPitr(latest);
      expect(proof.ok).toBe(false);
      expect(proof.error).toMatch(new RegExp(`^staging/wal/${folder}/ holds WAL up to ${segments.at(-1) ?? ""}, further than ${second} in the newest base backup's folder staging/wal/${copy}/`)); // prettier-ignore
      const real = await verifyPitr({ ...latest, intoVolume: true, testQuery: { db: "postgres", sql: "SELECT to_regclass('pitr_later') IS NULL" } }); // prettier-ignore
      expect(real.error).toBeUndefined();
      expect(real.testOutput).toBe("t"); // the later table is lost without an error: why it is named
      expect(real.checks.some((c) => c.startsWith(`wal_folder|warn|staging/wal/${folder}/ holds WAL up to `))).toBe(true); // prettier-ignore
      // The database goes on archiving to its own folder: the copy is still named, beside the newer WAL.
      psql("CREATE TABLE pitr_still_running ()");
      await archiveNow();
      const running = await verifyPitr(latest);
      expect(running.ok).toBe(false);
      expect(running.error).toMatch(new RegExp(`^staging/wal/${folder}/ holds \\d+ newer WAL files .*; staging/wal/${folder}/ holds WAL up to `)); // prettier-ignore
    } finally {
      sh("docker", ["volume", "rm", volume]);
      mc(`mc rm --recursive --versions --force ${at(copy)}/ >/dev/null`);
    }

    // The same copy in staging/wal/ itself, which names no cluster: the files of the base backup do.
    const copied = `base_${start}`;
    const inRoot = [`basebackups_005/${copied}`, ...[first, second].map((s) => `wal_005/${s}.zst`)];
    const sentinel = `basebackups_005/${copied}_backup_stop_sentinel.json`;
    mc(`mc cp --recursive ${at(folder)}/basebackups_005/ ${at("basebackups_005/")} >/dev/null && mc cp ${wal} ${at("wal_005/")} >/dev/null`); // prettier-ignore
    try {
      const further = `staging/wal/${folder}/ holds WAL up to [0-9A-F]{24}, further than ${second} in the newest base backup's folder staging/wal/`;
      const shown = `${further}, whose files are of the same database cluster: expected for up to 35 days if this database was restored twice from one backup or went back to its old host, or an older Postgres image runs; if not`;
      const proof = await verifyPitr(latest);
      expect(proof.ok).toBe(false);
      expect(proof.error).toMatch(new RegExp(shown));
      const said: string[] = [];
      const real = await verifyPitr({ ...latest, intoVolume: true, log: (l) => said.push(l), testQuery: { db: "postgres", sql: "SELECT to_regclass('pitr_later') IS NULL" } }); // prettier-ignore
      expect(real.error).toBeUndefined();
      expect(real.testOutput).toBe("t");
      const warned = real.checks.filter((c) => new RegExp(`^wal_folder\\|warn\\|${further}`).test(c)); // prettier-ignore
      expect(warned).toEqual([expect.stringMatching(new RegExp(shown))]);
      expect(said.some((l) => new RegExp(`^WARNING: ${shown}`).test(l))).toBe(true);

      // A control file cut short: pg_controldata runs and can't read it. The sentinel last, so nothing is "added later".
      const part = `staging/wal/basebackups_005/${copied}/tar_partitions/pg_control.tar.zst`;
      const cut = Buffer.concat([tarHeader("global/pg_control", 100, Date.now()), Buffer.alloc(512 + 1024)]); // prettier-ignore
      await purge(part);
      await purge(`staging/wal/${sentinel}`);
      await put(part, encrypt(zstdCompressSync(cut)));
      mc(`mc cp ${at(folder)}/${sentinel} ${at(sentinel)} >/dev/null`);
      const unreadable = await verifyPitr(latest);
      expect(unreadable.error).toBe(`base backup ${copied} has no readable control file`);
      expect(containerGone()).toBe(true);
    } finally {
      sh("docker", ["volume", "rm", volume]);
      for (const key of inRoot) await purge(`staging/wal/${key}`);
    }

    // An older image ignores the file: WAL goes back to staging/wal/, without a base backup of its own there.
    rmSync(file);
    psql("INSERT INTO pitr_probe VALUES ('D')");
    await archiveNow();
    const lost = await verifyPitr(latest);
    expect(lost.ok).toBe(false);
    expect(lost.error).toMatch(/^staging\/wal\/ holds \d+ newer WAL files \(uploaded .*\) that this base backup can't use: if the database still runs, 'sudo moz-backup wal-on staging' on its host/); // prettier-ignore
    expect(containerGone()).toBe(true);
  }, 1_500_000);

  it("[P5-12] a host rebuilt from a restore (timeline 2, whose history file is not in the archive) can be restored again from its own backups", async () => {
    const volume = "moz-staging_pgdata";
    const rebuilt = `moz-pitr-rebuilt-${String(process.pid)}`;
    const lever = path.join(T, "lever2");
    sh("docker", ["volume", "rm", volume]);
    try {
      // The lost host: its last segments (the test above) went to staging/wal/, which a real restore names and survives.
      const restored = await verifyPitr(opts({ target: "latest", intoVolume: true }));
      expect(restored.error).toBeUndefined();
      expect(restored.checks.some((c) => /^wal_folder\|warn\|staging\/wal\/ holds \d+ newer WAL files/.test(c))).toBe(true); // prettier-ignore
      must("docker", ["rm", "-f", PG]);

      mkdirSync(lever, { mode: 0o755 });
      chmodSync(lever, 0o755);
      must("docker", ["run", "-d", "--name", rebuilt, "--platform", "linux/amd64", "--network", NET, "--user", "999:999", "-v", `${volume}:/var/lib/postgresql/data`, "-v", `${CONF}:/run/moz/walg:ro`, "-v", `${lever}:/run/moz/backup-lever:ro`, "-e", "POSTGRES_PASSWORD=not-used", IMAGE, "postgres", "-c", "archive_mode=on", "-c", "archive_command=/usr/local/bin/moz-walg wal-push %p"]); // prettier-ignore
      const inNew = (...args: string[]) =>
        sh("docker", ["exec", "-u", "postgres", rebuilt, ...args]);
      const sql = (q: string) =>
        inNew("psql", "-X", "-A", "-t", "-d", "postgres", "-c", q).stdout.toString().trim();
      await until(() => inNew("pg_isready", "-q").status === 0, "the rebuilt cluster to start");
      const id = inNew("/usr/local/bin/moz-walg", "cluster-id").stdout.toString().trim();
      writeFileSync(path.join(lever, "wal-folder"), `${id}-20261224T210000Z\n`, { mode: 0o644 });
      const base = inNew("/usr/local/bin/moz-walg", "backup-push");
      expect(base.status, base.stderr.toString().slice(-600)).toBe(0);
      sql("INSERT INTO pitr_probe VALUES ('R')");
      const last = sql("SELECT pg_walfile_name(pg_current_wal_lsn())");
      expect(last.slice(0, 8)).toBe("00000002");
      sql("SELECT pg_switch_wal()");
      await until(() => sql("SELECT coalesce(last_archived_wal, '') FROM pg_stat_archiver") >= last, "the rebuilt cluster's WAL"); // prettier-ignore

      const again = await verifyPitr(opts({ target: "latest", testQuery: { db: "postgres", sql: "SELECT string_agg(v, ',' ORDER BY v) FROM pitr_probe" } })); // prettier-ignore
      expect(again.error).toBeUndefined();
      expect(again.testOutput).toBe("A,B,C,R");
      expect(again.checks[0]).toContain("base_00000002");
    } finally {
      sh("docker", ["rm", "-f", rebuilt]);
      sh("docker", ["volume", "rm", volume]);
    }
  }, 900_000);
});
