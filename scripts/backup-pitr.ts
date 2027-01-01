/**
 * `pnpm backup:verify --wal --target-time <ISO with zone>` (P0-15 D3b, AC4): proves on a developer's laptop that
 * the WAL archive in R2 (B2 until H-102, T-1) restores the database to a point in time. The host never holds the
 * private key, so like the dump verify (D3) this runs only here.
 *
 * The archive is one folder per `moz-backup wal-on`, `<env>/wal/<cluster id>-<UTC stamp>/` (P5-12 step H), or
 * `<env>/wal/` itself (before that). A base backup is only ever replayed with the WAL of its own folder; newer WAL
 * in another folder is named (and fails a proof to the latest), and the restored cluster's id must be the folder's.
 *
 * Steps: list every object under `<env>/wal/` (B2: every version; R2 has none) with the read-only restore key;
 * take the newest base backup whose
 * stop sentinel finished (and was uploaded) before the target; select that backup's files and the WAL segments
 * of its timeline from its start segment up to those uploaded within 30 min after the target; download the
 * ciphertext (oldest version of each key) into the run's 0700 directory. Every data object must be an OpenPGP
 * message: a plaintext object in the bucket fails the run. The LAPTOP's gpg decrypts (pinentry through the agent;
 * the private key and its passphrase never enter a container) and the plaintext, still zstd, goes straight into a
 * tmpfs of a scratch container of the staging/production Postgres image: `--network none`, read-only root, no
 * capabilities, noexec tmpfs, no mounts. There wal-g reads it as local file storage (no network, no key):
 * `backup-fetch`, then Postgres replays WAL to the target with the image's own config files, promotes, and
 * infra/backup/checks.sql runs.
 *
 * Everything in the bucket is treated as hostile (design check, 16 Nov): whoever holds the host's list+write key
 * can upload objects validly encrypted to the public key. So object keys are matched against an allowlist and
 * never used as paths (local and container names are built here), sizes are capped, the timeline is pinned to
 * the base backup's, the oldest version of each key is used, and the server log is parsed for two known lines
 * only, never printed (it can quote row values). What is added more than WAL_SLACK_MS after the target counts for
 * nothing (only MAX_PAGES of it stop the listing): objects count by upload time, and what is added to a base backup
 * after its sentinel (which wal-g uploads last) is left out. What is added earlier can stop the restore, with an error.
 *
 * It can also PASS and give back older or changed data: whoever holds the token can copy a genuine base backup with its
 * first WAL files into a newer folder, or forge a complete one, and `latest` takes the newest. WAL that goes further in
 * another folder is named (mayBeCopy; a proof fails on it when both are of one cluster, by the folders' names or, for a
 * base backup in `<env>/wal/` itself, by its own files), but a forger can fake that too. After a possible leak: never
 * `latest`, a target before the leak, and check the time of the last commit (RUNBOOK §6).
 */
import {
  type ChildProcessByStdio,
  spawn,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import { once } from "node:events";
import { createWriteStream, readFileSync } from "node:fs";
import path from "node:path";
import { Transform, type Readable, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  asResult,
  type BackupConstants,
  type BackupEnv,
  fail,
  failureReason,
  gpgPath,
  gpgTty,
  importPinnedKey,
  isOpenPgp,
  printable,
  S3_LIMITS,
  type VerifyResult,
  withRun,
} from "./lib/backup-common";

/** WAL uploaded up to this long after the target is fetched (archive_timeout is 60 s, plus retries). */
export const WAL_SLACK_MS = 30 * 60_000;
/** A week of WAL at one segment a minute is ~10k objects; base backups are weekly. */
export const MAX_OBJECTS = 30_000;
export const MAX_BYTES = 8 * 1024 ** 3;
/** Objects a listing keeps (uploaded by the time that matters): bounds the memory. */
export const MAX_LISTED = 200_000;
/** Listing pages of up to 1,000 keys, kept or not: bounds the time (one request each). */
export const MAX_PAGES = 2_000;
export const MAX_SENTINELS = 100;
/** An upload to a base backup this long after its stop sentinel was not made by wal-g (its sentinel goes up last). */
export const BASE_SLACK_MS = 5_000;
export const MAX_JSON_BYTES = 1024 * 1024;
/** A WAL segment is 16 MiB before compression. */
const MAX_WAL_PLAIN = 64 * 1024 * 1024;
const MAX_DATA_PLAIN = 4 * 1024 ** 3;
const MIB = 1024 * 1024;

const DATA_ROOT = "/var/lib/postgresql/data";
/** The proof's data directory; a kept restore uses the volume's root, where the Compose Postgres looks. */
const SCRATCH_PGDATA = `${DATA_ROOT}/pgdata`;
const RESTORE = "/restore";
// The image keeps the server binaries in /usr/lib/postgresql/17/bin (infra/postgres/Dockerfile: PG 17).
const SAFE_PATH = "PATH=/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/bin:/bin";
const ZSTD_MAGIC = "28b52ffd";
/**
 * Every psql session in the restored (untrusted) cluster: client options beat per-role settings, so a crafted
 * `ALTER ROLE … SET session_preload_libraries` or a PG 17 login event trigger never runs (security review, 16 Nov).
 */
const PSQL_ENV = [
  "-e",
  "PGOPTIONS=-c event_triggers=off -c session_preload_libraries= -c local_preload_libraries=",
];

export interface Version {
  key: string;
  versionId?: string | undefined;
  size: number;
  lastModified?: Date | undefined;
}

/** The oldest version of each key (an overwrite can't replace what was archived), and the keys that have more. */
export function oldestVersions(versions: Version[]): {
  objects: Map<string, Version>;
  overwritten: string[];
} {
  const objects = new Map<string, Version>();
  const counts = new Map<string, number>();
  for (const v of versions) {
    counts.set(v.key, (counts.get(v.key) ?? 0) + 1);
    const seen = objects.get(v.key);
    const older =
      !seen || (v.lastModified?.getTime() ?? Infinity) < (seen.lastModified?.getTime() ?? Infinity);
    if (older) objects.set(v.key, v);
  }
  const overwritten = [...counts].filter(([, n]) => n > 1).map(([key]) => key);
  return { objects, overwritten };
}

const BASE = /^base_([0-9A-F]{8})([0-9A-F]{16})$/;

/**
 * A key under `<env>/wal/` → its WAL folder and the rest. The folder is `<cluster id>-<UTC stamp>` as `moz-backup
 * wal-on` names it (rebuilt from the parsed parts), or "" for `<env>/wal/` itself. Anything else there is ignored.
 */
export function inArchive(key: string, env: BackupEnv): { folder: string; rest: string } | null {
  const m = /^(staging|production)\/wal\/(?:([0-9]{10,20})-([0-9]{8}T[0-9]{6}Z)\/)?((?:wal_005|basebackups_005)\/.*)$/.exec(key); // prettier-ignore
  if (m?.[1] !== env) return null;
  const [, , id, stamp, rest = ""] = m;
  return { folder: id && stamp ? `${id}-${stamp}` : "", rest };
}

/** Where a WAL folder's objects are: `<env>/wal/<folder>/`, or `<env>/wal/` for "". */
const archiveRoot = (env: BackupEnv, folder: string): string =>
  folder === "" ? `${env}/wal/` : `${env}/wal/${folder}/`;

/** `…/basebackups_005/base_<24 hex>_backup_stop_sentinel.json` → its WAL folder and the base backup's name. */
export function sentinelBase(key: string, env: BackupEnv): { folder: string; base: string } | null {
  const at = inArchive(key, env);
  const m = /^basebackups_005\/(base_[0-9A-F]{24})_backup_stop_sentinel\.json$/.exec(
    at?.rest ?? "",
  );
  return at && m?.[1] ? { folder: at.folder, base: m[1] } : null;
}

export interface Sentinel {
  finish: Date;
  uncompressedBytes: number;
}

/** wal-g's stop sentinel: FinishTime (required) and UncompressedSize (sizes the scratch data directory). */
export function parseSentinel(text: string): Sentinel | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null) return null;
  const { FinishTime, UncompressedSize } = json as Record<string, unknown>;
  if (typeof FinishTime !== "string") return null;
  const finish = new Date(FinishTime);
  if (Number.isNaN(finish.getTime())) return null;
  const size =
    typeof UncompressedSize === "number" &&
    Number.isFinite(UncompressedSize) &&
    UncompressedSize > 0
      ? UncompressedSize
      : 0;
  return { finish, uncompressedBytes: size };
}

export interface BaseCandidate extends Sentinel {
  /** The WAL folder it is in ("" = `<env>/wal/` itself). */
  folder: string;
  base: string;
  lastModified?: Date | undefined;
}

/**
 * The newest base backup that finished before the target. FinishTime is written by the host, so the sentinel's
 * upload time (the server's clock) must be before the target too.
 */
export function chooseBase(candidates: BaseCandidate[], target: Date): BaseCandidate | null {
  let best: BaseCandidate | null = null;
  for (const c of candidates) {
    if (!c.lastModified || c.lastModified.getTime() > target.getTime()) continue;
    if (c.finish.getTime() >= target.getTime()) continue;
    if (!best || c.finish > best.finish) best = c;
  }
  return best;
}

/**
 * The stop sentinels uploaded by the target, newest first, at most MAX_SENTINELS, and how many more there are. Later
 * ones are dropped before the cut, so a flood of them can't push out the genuine ones.
 */
export function sentinelsBefore(
  objects: Map<string, Version>,
  env: BackupEnv,
  target: Date,
): { newest: Version[]; left: number } {
  const time = (v: Version) => v.lastModified?.getTime() ?? Infinity;
  const all = [...objects.values()]
    .filter((v) => sentinelBase(v.key, env) && time(v) <= target.getTime())
    .sort((a, b) => time(b) - time(a));
  const newest = all.slice(0, MAX_SENTINELS);
  return { newest, left: all.length - newest.length };
}

export type Kind = "json" | "data" | "wal";

export interface Selected extends Version {
  kind: Kind;
  /** Where it goes under /restore: built from the parsed parts, never copied from the key. */
  name: string;
}

/** A file inside the base backup's directory, from wal-g 3's fixed set; anything else fails the run. */
export function baseFile(rest: string): { kind: Kind; name: string } | null {
  if (rest === "metadata.json" || rest === "files_metadata.json")
    return { kind: "json", name: rest };
  const part = /^tar_partitions\/part_(\d{1,6})\.tar\.zst$/.exec(rest);
  if (part) return { kind: "data", name: `tar_partitions/part_${part[1] ?? ""}.tar.zst` };
  const fixed = /^tar_partitions\/(backup_label|pg_control)\.tar\.zst$/.exec(rest);
  if (fixed) return { kind: "data", name: `tar_partitions/${fixed[1] ?? ""}.tar.zst` };
  return null;
}

/** A WAL segment (or a backup history file) in `wal_005/`: timeline, segment number and our name for it. */
export function walFile(name: string): { tli: string; segno: string; name: string } | null {
  const m = /^([0-9A-F]{8})([0-9A-F]{16})(\.[0-9A-F]{8}\.backup)?\.zst$/.exec(name);
  if (!m) return null;
  const [, tli = "", segno = "", backup = ""] = m;
  return { tli, segno, name: `${tli}${segno}${backup}.zst` };
}

/**
 * The keys in a base backup's folder uploaded after its stop sentinel. wal-g uploads the sentinel last, so it made
 * none of them: someone with the host's token did.
 */
export function addedToBase(
  objects: Map<string, Version>,
  env: BackupEnv,
  folder: string,
  base: string,
): Set<string> {
  const root = `${archiveRoot(env, folder)}basebackups_005/${base}`;
  const finished = objects.get(`${root}_backup_stop_sentinel.json`)?.lastModified?.getTime();
  if (finished === undefined) return new Set();
  return new Set(
    [...objects.values()]
      .filter((v) => v.key.startsWith(`${root}/`))
      .filter((v) => (v.lastModified?.getTime() ?? 0) > finished + BASE_SLACK_MS)
      .map((v) => v.key),
  );
}

/**
 * The data partitions `files_metadata.json` lists that aren't among the selected names; null when it lists none.
 * wal-g restores whatever partitions are there and doesn't report a missing one.
 */
export function missingParts(filesMetadata: unknown, names: string[]): string[] | null {
  const sets = (filesMetadata as { TarFileSets?: unknown } | null)?.TarFileSets;
  if (typeof sets !== "object" || sets === null) return null;
  const listed = Object.keys(sets);
  if (listed.length === 0) return null;
  const have = new Set(names.map((n) => n.split("/tar_partitions/")[1]));
  return listed.filter((part) => !have.has(part));
}

/**
 * What the restore needs from the base backup's own WAL folder: its files and sentinel (without what was added after
 * it), and its timeline's WAL from its start segment up to WAL_SLACK_MS after the target. Throws on an unknown file in
 * the base backup, a missing file or start segment, a JSON file over MAX_JSON_BYTES, or more than MAX_OBJECTS / MAX_BYTES.
 */
export function selectObjects(
  objects: Map<string, Version>,
  env: BackupEnv,
  folder: string,
  base: string,
  target: Date,
): Selected[] {
  const m = BASE.exec(base) ?? fail(`not a base backup name: ${printable(base)}`);
  const [, tli = "", startSeg = ""] = m;
  const root = archiveRoot(env, folder);
  const baseDir = `${root}basebackups_005/${base}/`;
  const walDir = `${root}wal_005/`;
  const sentinel = `${root}basebackups_005/${base}_backup_stop_sentinel.json`;
  const limit = target.getTime() + WAL_SLACK_MS;
  const added = addedToBase(objects, env, folder, base);
  const selected: Selected[] = [];
  for (const [key, v] of objects) {
    if (key === sentinel) {
      selected.push({
        ...v,
        kind: "json",
        name: sentinel,
      });
    } else if (key.startsWith(baseDir)) {
      if (added.has(key)) continue;
      if (!v.lastModified) fail(`${printable(key)} has no upload time in the listing`);
      const file = baseFile(key.slice(baseDir.length));
      if (!file) fail(`unexpected object in base backup ${base}: ${printable(key)}`);
      else
        selected.push({
          ...v,
          kind: file.kind,
          name: `${baseDir}${file.name}`,
        });
    } else if (key.startsWith(walDir)) {
      const wal = walFile(key.slice(walDir.length));
      // Other timelines, .history and .partial files are never fetched: recovery stays on the base's timeline.
      if (!wal || wal.tli !== tli || wal.segno < startSeg) continue;
      if (!v.lastModified) fail(`${printable(key)} has no upload time in the listing`);
      if ((v.lastModified?.getTime() ?? Infinity) > limit) continue;
      selected.push({ ...v, kind: "wal", name: `${walDir}${wal.name}` });
    }
  }
  const names = new Set(selected.map((s) => s.name));
  const need = [
    sentinel,
    `${baseDir}metadata.json`,
    `${baseDir}files_metadata.json`,
    `${baseDir}tar_partitions/pg_control.tar.zst`,
    `${walDir}${tli}${startSeg}.zst`,
  ];
  for (const n of need) if (!names.has(n)) fail(`${n} is missing from the archive`);
  if (!selected.some((s) => /\/part_\d+\.tar\.zst$/.test(s.name))) {
    fail(`base backup ${base} has no data partition`);
  }
  if (selected.length > MAX_OBJECTS) {
    fail(
      `${String(selected.length)} objects to fetch, more than ${String(MAX_OBJECTS)}: take a newer base backup (moz-backup base)`,
    );
  }
  // By the listed size, before any download (fetchTo takes no more bytes than listed).
  for (const s of selected) {
    if (s.kind === "json" && s.size > MAX_JSON_BYTES)
      fail(`${printable(s.key)} is larger than ${String(MAX_JSON_BYTES)} bytes`);
  }
  const bytes = selected.reduce((sum, s) => sum + s.size, 0);
  if (bytes > MAX_BYTES) fail(`${String(bytes)} bytes to fetch, more than ${String(MAX_BYTES)}`);
  return selected.sort((a, b) => (a.name < b.name ? -1 : 1));
}

export interface OtherWal {
  folder: string;
  /** Set when it is the chosen folder's WAL of another timeline. */
  timeline?: string;
  segments: number;
  from: Date;
  to: Date;
}

/**
 * WAL segments a restore from the chosen base backup doesn't contain: uploaded (by `until`) after the last one of its
 * own folder and timeline, to another folder or, on another timeline, to the same one. Another folder: a base backup
 * failed after a `wal-on`, or an older Postgres image went back to `<env>/wal/`. Another timeline: the database was
 * restored on the same host and no base backup was taken since.
 */
export function newerWalElsewhere(
  objects: Map<string, Version>,
  env: BackupEnv,
  folder: string,
  tli: string,
  until: Date,
): OtherWal[] {
  const uploads = new Map<string, { folder: string; tli: string; times: number[] }>();
  for (const v of objects.values()) {
    const at = inArchive(v.key, env);
    const uploaded = v.lastModified?.getTime();
    if (!at?.rest.startsWith("wal_005/")) continue;
    const wal = walFile(at.rest.slice("wal_005/".length));
    if (!wal || uploaded === undefined || uploaded > until.getTime()) continue;
    // One entry per other folder; the chosen folder has one per timeline.
    const timeline = at.folder === folder ? wal.tli : "";
    const key = `${at.folder}/${timeline}`;
    const entry = uploads.get(key) ?? { folder: at.folder, tli: timeline, times: [] };
    entry.times.push(uploaded);
    uploads.set(key, entry);
  }
  const newest = (list: number[]) => list.reduce((a, b) => Math.max(a, b), 0);
  const own = `${folder}/${tli}`;
  const last = newest(uploads.get(own)?.times ?? []);
  return [...uploads]
    .filter(([key]) => key !== own)
    .map(([, u]) => ({ ...u, later: u.times.filter((t) => t > last) }))
    .filter(({ later }) => later.length > 0)
    .map(({ folder: other, tli: timeline, later }) => ({
      folder: other,
      ...(timeline === "" ? {} : { timeline }),
      segments: later.length,
      from: new Date(later.reduce((a, b) => Math.min(a, b))),
      to: new Date(newest(later)),
    }));
}

export interface HigherWal {
  folder: string;
  /** The last segment there (timeline + segment number), and the last one in the chosen folder. */
  last: string;
  own: string;
}

/**
 * The folders of the same database cluster whose WAL (uploaded by `until`) goes further than the chosen folder's: a
 * later segment, or a later timeline. Every `wal-on` goes on where the folder before it stopped, so the chosen, newest
 * one should be the furthest; a copy of an older base backup and its first WAL files is not. The chosen folder counts
 * with all that is listed (its first segments can be uploaded just after `until`). A folder without a cluster id ("")
 * counts as the same cluster. Chosen in `<env>/wal/` itself, every other folder is named, however far its WAL goes: a
 * `wal-on` has used folders with a cluster id since, and a made-up file with a high number there would hide them (P5-14).
 */
export function higherWalElsewhere(
  objects: Map<string, Version>,
  env: BackupEnv,
  folder: string,
  until: Date,
): HigherWal[] {
  const last = new Map<string, string>();
  for (const v of objects.values()) {
    const at = inArchive(v.key, env);
    if (!at?.rest.startsWith("wal_005/")) continue;
    const wal = walFile(at.rest.slice("wal_005/".length));
    if (!wal) continue;
    if (at.folder !== folder && (v.lastModified?.getTime() ?? Infinity) > until.getTime()) continue;
    const segment = `${wal.tli}${wal.segno}`;
    if (segment > (last.get(at.folder) ?? "")) last.set(at.folder, segment);
  }
  const cluster = (f: string) => f.split("-")[0] ?? "";
  const own = last.get(folder) ?? "";
  return [...last]
    .filter(([other, segment]) => other !== folder && (folder === "" || segment > own))
    .filter(([other]) => other === "" || folder === "" || cluster(other) === cluster(folder))
    .map(([other, segment]) => ({ folder: other, last: segment, own }));
}

/**
 * Which of those say that the chosen base backup may be a copy: all but a newer folder without a base backup of its own
 * whose newer WAL `newer` names already (a `wal-on` whose base backup failed). `sameCluster` is false when either folder
 * is `<env>/wal/` itself: that names no cluster, so it may be another database's WAL (rebuilt from a dump since). When
 * the chosen base backup is the one there, all of them stay: its own files settle it once they are unpacked
 * (copiesOfCluster).
 */
export function mayBeCopy(
  higher: HigherWal[],
  newer: OtherWal[],
  folder: string,
  bases: { folder: string }[],
): (HigherWal & { sameCluster: boolean })[] {
  const stamp = (f: string) => f.split("-")[1] ?? "";
  return higher
    .filter(
      (h) =>
        folder === "" ||
        stamp(h.folder) <= stamp(folder) ||
        bases.some((b) => b.folder === h.folder) ||
        !newer.some((w) => w.folder === h.folder),
    )
    .map((h) => ({ ...h, sameCluster: h.folder !== "" && folder !== "" }));
}

/**
 * For a base backup in `<env>/wal/` itself: the flagged folders of the cluster its own files name (`pg_controldata`).
 * Their WAL is the same database's after all, so the base backup may be a copy put there with the host's token.
 */
export const copiesOfCluster = <T extends { folder: string }>(
  copies: T[],
  clusterId: string,
): T[] => (clusterId === "" ? [] : copies.filter((c) => c.folder.split("-")[0] === clusterId));

/**
 * The cluster id pg_controldata reads in an unpacked base backup, "" when it ran and couldn't tell. A timeout or a
 * dropped Docker call says nothing about the file: tried once more, then `ran` is false.
 */
export function controlId(
  read: () => Pick<SpawnSyncReturns<string>, "status" | "stdout" | "stderr">,
): { id: string; ran: boolean } {
  const once = () => {
    const r = read();
    const id = /^Database system identifier: +(\d+)$/m.exec(r.stdout || "")?.[1] ?? "";
    const ran = r.status === 0 || /^pg_controldata: /m.test(r.stderr || "");
    return { id: r.status === 0 ? id : "", ran };
  };
  const first = once();
  return first.ran ? first : once();
}

/** recovery_target_time as Postgres reads it, from the parsed instant (never the raw argument). */
export const pgTime = (at: Date): string => at.toISOString().replace("T", " ").replace("Z", "+00");

/** "recovery stopping before commit of transaction 755, time 2026-11-16 08:30:26.37+00" → that time. */
export function stoppedAt(serverLog: string): Date | null {
  const m = /recovery stopping (?:before|after) (?:commit|abort) of transaction \d+, time (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)\+00\b/.exec(serverLog); // prettier-ignore
  if (!m) return null;
  const at = new Date(`${m[1] ?? ""}T${m[2] ?? ""}Z`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * "last completed transaction was at log time 2026-12-23 01:14:59.8+00": the newest commit in the archived WAL,
 * logged when replay runs to its end (target "latest": what a lost host's restore gives back).
 */
export function lastReplayed(serverLog: string): Date | null {
  const m = /last completed transaction was at log time (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)\+00\b/.exec(serverLog); // prettier-ignore
  if (!m) return null;
  const at = new Date(`${m[1] ?? ""}T${m[2] ?? ""}Z`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * Where a "latest" replay ended: the newest commit, or, when the archived WAL holds none after the base backup (a new or
 * idle database, or an archive that stopped), the end of that backup. Only once Postgres says the replay is over; a commit
 * time we can't read is null.
 */
export function replayedTo(
  serverLog: string,
  baseFinished: Date,
): { at: Date; commit: boolean } | null {
  const last = lastReplayed(serverLog);
  if (last) return { at: last, commit: true };
  const over = /\bredo done at /.test(serverLog) && /\barchive recovery complete\b/.test(serverLog);
  if (!over || serverLog.includes("last completed transaction was at")) return null;
  return { at: baseFinished, commit: false };
}

export type ReplayedTo = NonNullable<ReturnType<typeof replayedTo>>;

const NO_LATER_COMMIT =
  "pitr|warn|no commit in the archived WAL after the base backup: right for a new or idle database; on a database in use, the archive stopped just after that backup, and what was committed since is not in this copy";

/** The check lines of a "latest" replay: without a commit they claim nothing about the database, only about the archive. */
export function latestChecks(
  base: string,
  walCount: number,
  end: ReplayedTo,
  baseFinished: Date,
): string[] {
  const pass = `pitr|pass|base ${base} + ${String(walCount)} WAL files replayed to the end of the archive;`;
  const at = end.at.toISOString();
  if (end.commit && end.at > baseFinished) return [`${pass} last commit at ${at}`];
  // A commit made while the base backup ran is in every copy: it says nothing about the archive after the backup.
  if (end.commit) {
    return [
      `${pass} last commit at ${at}, while the base backup was still running`,
      NO_LATER_COMMIT,
    ];
  }
  return [
    `${pass} no commit in the archived WAL after the base backup, which ended at ${at}`,
    NO_LATER_COMMIT,
  ];
}

/** What a "latest" replay tells its caller. */
export function replayEnd(end: ReplayedTo): Pick<PitrResult, "stoppedAt" | "noCommitSince"> {
  const at = end.at.toISOString();
  return end.commit ? { stoppedAt: at } : { noCommitSince: at };
}

/** How far to replay: a point in time, or everything the archive holds (the host is gone: least data lost). */
export type PitrTarget = Date | "latest";

/** Postgres' recovery target settings. Without a time, archive recovery ends (and promotes) at the end of the WAL. */
export function targetSettings(target: PitrTarget): string[] {
  if (target === "latest") return [];
  return [
    `recovery_target_time=${pgTime(target)}`,
    "recovery_target_inclusive=on",
    "recovery_target_action=promote",
  ];
}

/**
 * The first WAL segment missing between the oldest and the newest selected one, or null. Replay "to the latest"
 * silently ends at a gap, so it is named (16 MiB segments: 256 per log number).
 */
export function walGap(names: string[]): string | null {
  const segments = names
    .map((n) => /([0-9A-F]{8})([0-9A-F]{8})([0-9A-F]{8})\.zst$/.exec(n))
    .filter((m) => m !== null)
    .map((m) => ({
      tli: m[1] ?? "",
      n: Number.parseInt(m[2] ?? "0", 16) * 256 + Number.parseInt(m[3] ?? "0", 16),
    }))
    .sort((a, b) => a.n - b.n);
  for (const [i, s] of segments.entries()) {
    const next = segments[i + 1];
    if (next && next.n > s.n + 1) {
      const hex = (v: number) => v.toString(16).toUpperCase().padStart(8, "0");
      return `${s.tli}${hex(Math.floor((s.n + 1) / 256))}${hex((s.n + 1) % 256)}`;
    }
  }
  return null;
}

/** The volume a restore may fill: one environment's Compose Postgres volume (moz-deploy's project names). */
export const restoreVolume = (env: BackupEnv): string => `moz-${env}_pgdata`;

/**
 * Bytes of the scratch container's tmpfs mounts and its memory limit (charged only as they fill). The data directory
 * needs the cluster plus the WAL that recovery keeps between two restartpoints: about 1 GB (`max_wal_size`) whatever
 * the cluster's size, so 1 GB of room failed on a day of WAL (KI-400).
 */
export function scratchSizes(
  bytes: number,
  uncompressedBytes: number,
): { restore: number; data: number; memory: number } {
  const restore = Math.ceil(bytes * 1.1) + 64 * MIB;
  const data = Math.ceil(uncompressedBytes * 1.2) + 4096 * MIB;
  return { restore, data, memory: restore + data + 512 * MIB };
}

/**
 * The scratch container's process limits. `--init`: wal-g leaves one orphaned prefetch process per WAL file, and
 * `sleep` as PID 1 never reaps them, so a replay of more than ~250 files hit the limit and broke off (KI-400).
 */
export const SCRATCH_LIMITS = ["--init", "--cpus", "1", "--pids-limit", "256"];

/** The failures we name; any other server output stays in the container (it can quote row values). */
export function recoveryFailure(serverLog: string, target: PitrTarget): string {
  // Our own limits first: a restore_command that fails on them reads to Postgres as "the WAL ends here".
  if (/No space left on device/.test(serverLog)) {
    return "the scratch container ran out of room during the replay: a limit of this test, not of the backup (KI-400)";
  }
  if (/Resource temporarily unavailable/.test(serverLog)) {
    return "the scratch container ran out of processes during the replay: a limit of this test, not of the backup (KI-400)";
  }
  if (
    target !== "latest" &&
    /recovery ended before configured recovery target was reached/.test(serverLog)
  ) {
    return `the archived WAL ends before ${target.toISOString()}: it is not archived yet, or was uploaded more than ${String(WAL_SLACK_MS / 60_000)} min after that time`;
  }
  return "the point-in-time recovery stopped with an error (server log withheld: it can quote data)";
}

/** One ustar header (512 bytes). Names are ours (≤ 100 bytes after a ≤ 155-byte prefix), never from a key. */
export function tarHeader(name: string, size: number, mtime: number): Buffer {
  let prefix = "";
  let base = name;
  if (name.length > 100) {
    const cut = name.lastIndexOf("/", 155);
    prefix = name.slice(0, cut);
    base = name.slice(cut + 1);
  }
  if (
    !/^[A-Za-z0-9_./-]+$/.test(name) ||
    base.length > 100 ||
    prefix.length > 155 ||
    unsafePath(name)
  ) {
    throw new Error(`tar name not allowed: ${printable(name)}`);
  }
  if (size < 0 || size >= 8 ** 11) throw new Error("tar entry too large");
  const h = Buffer.alloc(512);
  const octal = (offset: number, length: number, n: number) =>
    h.write(`${n.toString(8).padStart(length - 1, "0")}\0`, offset, length, "ascii");
  h.write(base, 0, 100, "ascii");
  octal(100, 8, 0o600);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, Math.floor(mtime / 1000));
  h.write("        ", 148, 8, "ascii");
  h.write("0", 156, 1, "ascii");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  h.write(prefix, 345, 155, "ascii");
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return h;
}
const unsafePath = (name: string) =>
  name.split("/").some((p) => p === "" || p === "." || p === "..");

const tarEntry = (name: string, body: Buffer, mtime: number): Buffer =>
  Buffer.concat([
    tarHeader(name, body.length, mtime),
    body,
    Buffer.alloc((512 - (body.length % 512)) % 512),
  ]);

export interface PitrOptions {
  env: BackupEnv;
  keyFile: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  constants: BackupConstants;
  /** The staging/production Postgres image (infra/postgres: wal-g, the image's pg_hba). */
  image: string;
  repoRoot: string;
  target: PitrTarget;
  /**
   * Restore for real instead of proving it (P5-12 step K, RUNBOOK §14): the data directory is the environment's
   * Compose volume (`restoreVolume`), created here on the Docker host the `docker` on PATH talks to and kept, cleanly
   * shut down, once every check passed. An existing volume is refused, so a live database is never overwritten; a
   * failed or interrupted restore removes the volume it was filling. Default: a tmpfs, thrown away.
   */
  intoVolume?: boolean;
  /** Seconds for WAL replay to reach the target and promote. */
  readySeconds?: number;
  log?: (line: string) => void;
  /** Tests only: a query run in the restored cluster before it is removed. */
  testQuery?: { db: string; sql: string };
}

export interface PitrResult extends VerifyResult {
  /** The last commit replayed; absent when the archived WAL held none after the base backup. */
  stoppedAt?: string;
  /** Instead of `stoppedAt`: the end of the base backup the archived WAL held no commit after. */
  noCommitSince?: string;
  testOutput?: string | undefined;
}

/**
 * What a listing keeps, page by page: nothing uploaded after `notAfter`, so a flood of keys added later can't use up
 * MAX_LISTED. An object without an upload time is kept: selectObjects names it.
 */
class Listing {
  readonly kept: Version[] = [];
  private pages = 0;
  constructor(
    private readonly prefix: string,
    private readonly notAfter: Date,
  ) {}

  add(v: Version): void {
    if ((v.lastModified?.getTime() ?? 0) <= this.notAfter.getTime()) this.kept.push(v);
  }

  /** After each page, with whether another one follows. */
  endPage(more: boolean): void {
    this.pages++;
    if (this.kept.length > MAX_LISTED) {
      fail(
        `more than ${String(MAX_LISTED)} objects under ${this.prefix} from before ${this.notAfter.toISOString()} (RUNBOOK §6 "Too many objects")`,
      );
    }
    if (more && this.pages >= MAX_PAGES) {
      fail(
        `more than ${String(MAX_PAGES)} pages of objects under ${this.prefix} (RUNBOOK §6 "Too many objects")`,
      );
    }
  }
}

/**
 * Every object under `prefix` uploaded by `notAfter`: each version where the bucket keeps them (B2), else each current
 * object (R2 has no versions and no ListObjectVersions; its uploads are write-once or plain overwrites, so there is one
 * each).
 */
export async function listWalObjects(
  s3: Pick<S3Client, "send">,
  bucket: string,
  prefix: string,
  versioned: boolean,
  notAfter: Date,
): Promise<Version[]> {
  if (versioned) return listVersions(s3, bucket, prefix, notAfter);
  const out = new Listing(prefix, notAfter);
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    for (const v of page.Contents ?? []) {
      if (v.Key && typeof v.Size === "number")
        out.add({ key: v.Key, size: v.Size, lastModified: v.LastModified });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    out.endPage(token !== undefined);
  } while (token);
  return out.kept;
}

async function listVersions(
  s3: Pick<S3Client, "send">,
  bucket: string,
  prefix: string,
  notAfter: Date,
): Promise<Version[]> {
  const out = new Listing(prefix, notAfter);
  let keyMarker: string | undefined;
  let versionMarker: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionMarker,
      }),
    );
    for (const v of page.Versions ?? []) {
      if (v.Key && typeof v.Size === "number") {
        out.add({
          key: v.Key,
          versionId: v.VersionId,
          size: v.Size,
          lastModified: v.LastModified,
        });
      }
    }
    keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
    out.endPage(keyMarker !== undefined);
  } while (keyMarker);
  return out.kept;
}

const versionArg = (v: Version) =>
  v.versionId && v.versionId !== "null" ? { VersionId: v.versionId } : {};

async function getText(s3: S3Client, bucket: string, v: Version, max: number): Promise<string> {
  if (v.size > max)
    fail(`${printable(v.key)} is ${String(v.size)} bytes, more than ${String(max)}`);
  const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: v.key, ...versionArg(v) }));
  const text = (await got.Body?.transformToString()) ?? "";
  if (Buffer.byteLength(text) > max) fail(`${printable(v.key)} is larger than listed`);
  return text;
}

/** Downloads one version to `file`, refusing more bytes than the listing said; returns the first byte. */
async function fetchTo(
  s3: S3Client,
  bucket: string,
  v: Version,
  file: string,
): Promise<number | undefined> {
  const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: v.key, ...versionArg(v) }));
  if (!got.Body) fail(`${printable(v.key)} has no body`);
  let size = 0;
  let first: number | undefined;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (size === 0) first = chunk[0];
      size += chunk.length;
      if (size > v.size) {
        done(new Error(`${printable(v.key)} is larger than listed`));
        return;
      }
      done(null, chunk);
    },
  });
  await pipeline(got.Body as Readable, tap, createWriteStream(file, { mode: 0o600 }));
  if (size !== v.size)
    fail(`${printable(v.key)}: downloaded ${String(size)} bytes, listed ${String(v.size)}`);
  return first;
}

async function pool<T>(items: T[], width: number, each: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await each(items[i] as T, i);
      }
    }),
  );
}

let terminal: { name: string | undefined } | undefined;
/** The caller's environment with the terminal for pinentry; looked up once, since a restore decrypts many files. */
function gpgEnv(): NodeJS.ProcessEnv {
  terminal ??= { name: gpgTty() };
  const env = { ...process.env };
  if (terminal.name) env.GPG_TTY = terminal.name;
  // An empty one makes gpg-agent 2.4.8 refuse a good key (KI-366).
  else if (!env.GPG_TTY) delete env.GPG_TTY;
  return env;
}

/**
 * The bytes of the one OpenPGP literal data packet that `gpg --unwrap` leaves after removing the encryption layer
 * (RFC 4880 §4.2, §5.9). Why not `gpg --decrypt`: wal-g's Go OpenPGP library writes the literal packet in text
 * mode ("u"), and gpg then rewrites line endings on output, which corrupts the binary zstd stream (found on the
 * first end-to-end run, 16 Nov). wal-g's own reader ignores the mode; so does this. New-format headers with
 * one-, two-, five-octet and partial body lengths, and old-format headers with fixed or indeterminate length.
 * Anything else (a compressed packet, a second packet, a truncated one) is an error.
 */
export class LiteralBody extends Transform {
  private buf: Buffer = Buffer.alloc(0);
  private stage: "ctb" | "len" | "body" | "end" = "ctb";
  private newFormat = true;
  private oldLenOctets = 0;
  private indeterminate = false;
  private left = 0;
  private last = false;
  /** The literal packet's own header (format, name, date) until it is complete; null after. */
  private header: Buffer | null = Buffer.alloc(0);

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    try {
      this.drain();
      done();
    } catch (e) {
      done(e as Error);
    }
  }

  override _flush(done: TransformCallback): void {
    const complete =
      (this.stage === "end" || (this.indeterminate && this.stage === "body")) &&
      this.buf.length === 0 &&
      this.header === null;
    done(complete ? null : new Error("truncated OpenPGP literal packet"));
  }

  private drain(): void {
    for (;;) {
      if (this.stage === "ctb") {
        if (this.buf.length === 0) return;
        const c = this.buf[0] ?? 0;
        this.buf = this.buf.subarray(1);
        if ((c & 0xc0) === 0xc0) {
          if ((c & 0x3f) !== 11)
            throw new Error(`OpenPGP packet ${String(c & 0x3f)} is not literal data`);
          this.newFormat = true;
          this.stage = "len";
        } else if ((c & 0xc0) === 0x80) {
          if (((c >> 2) & 0x0f) !== 11)
            throw new Error(`OpenPGP packet ${String((c >> 2) & 0x0f)} is not literal data`);
          this.newFormat = false;
          const type = c & 3;
          if (type === 3) {
            this.indeterminate = true;
            this.stage = "body";
          } else {
            this.oldLenOctets = [1, 2, 4][type] ?? 1;
            this.stage = "len";
          }
        } else throw new Error("not an OpenPGP packet");
      } else if (this.stage === "len") {
        const b = this.buf;
        if (this.newFormat) {
          const a = b[0];
          if (a === undefined) return;
          if (a < 192) [this.left, this.last, this.buf] = [a, true, b.subarray(1)];
          else if (a < 224) {
            if (b.length < 2) return;
            [this.left, this.last, this.buf] = [
              ((a - 192) << 8) + (b[1] ?? 0) + 192,
              true,
              b.subarray(2),
            ];
          } else if (a === 255) {
            if (b.length < 5) return;
            [this.left, this.last, this.buf] = [b.readUInt32BE(1), true, b.subarray(5)];
          } else [this.left, this.last, this.buf] = [1 << (a & 0x1f), false, b.subarray(1)];
        } else {
          if (b.length < this.oldLenOctets) return;
          const n = this.oldLenOctets;
          this.left = n === 1 ? (b[0] ?? 0) : n === 2 ? b.readUInt16BE(0) : b.readUInt32BE(0);
          this.last = true;
          this.buf = b.subarray(n);
        }
        this.stage = "body";
      } else if (this.stage === "body") {
        const take = this.indeterminate ? this.buf.length : Math.min(this.left, this.buf.length);
        if (take > 0) {
          this.body(this.buf.subarray(0, take));
          this.buf = this.buf.subarray(take);
          if (!this.indeterminate) this.left -= take;
        }
        if (this.indeterminate || this.left > 0) return;
        this.stage = this.last ? "end" : "len";
      } else {
        if (this.buf.length > 0) throw new Error("data after the OpenPGP literal packet");
        return;
      }
    }
  }

  private body(data: Buffer): void {
    let rest = data;
    if (this.header !== null) {
      const h = Buffer.concat([this.header, rest]);
      const need = h.length >= 2 ? 2 + (h[1] ?? 0) + 4 : Infinity;
      if (h.length < need) {
        this.header = h;
        return;
      }
      if (![0x62, 0x74, 0x75].includes(h[0] ?? 0)) throw new Error("unknown literal data format");
      this.header = null;
      rest = h.subarray(need);
    }
    if (rest.length > 0) this.push(rest);
  }
}

/**
 * gpg removing the encryption layer only; LiteralBody takes the bytes out. The integrity check (MDC/AEAD) still
 * runs, but only at the end: the plaintext is already out when gpg exits 2 on a manipulated message, so every
 * caller checks the exit status before anything is used. gpg ignores --max-output with --unwrap: callers count.
 */
export function gpgDecrypt(
  home: string,
  file: string,
): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(
    "gpg",
    ["--homedir", gpgPath(home), "--batch", "--no-auto-key-retrieve", "--quiet", "--output", "-", "--unwrap", gpgPath(file)], // prettier-ignore
    { stdio: ["ignore", "pipe", "pipe"], env: gpgEnv() },
  );
}

const exited = (child: ReturnType<typeof spawn>): Promise<number | null> =>
  child.exitCode !== null
    ? Promise.resolve(child.exitCode)
    : once(child, "close").then(([c]) => c as number | null);

/** Decrypts one object into memory (WAL segments and JSON-sized things only). */
async function decryptToBuffer(
  home: string,
  file: string,
  max: number,
  label: string,
): Promise<Buffer> {
  const child = gpgDecrypt(home, file);
  const chunks: Buffer[] = [];
  let size = 0;
  const literal = new LiteralBody();
  literal.on("data", (b: Buffer) => {
    size += b.length;
    if (size <= max) chunks.push(b);
  });
  child.stderr.resume();
  const parsed = pipeline(child.stdout, literal).then(
    () => true,
    () => false,
  );
  const [code, ok] = await Promise.all([exited(child), parsed]);
  if (code !== 0) fail(`gpg could not decrypt ${label}`);
  if (size > max) fail(`${label} decrypts to more than ${String(max)} bytes`);
  if (!ok) fail(`${label} is not a single OpenPGP literal data packet`);
  const body = Buffer.concat(chunks);
  if (body.subarray(0, 4).toString("hex") !== ZSTD_MAGIC) fail(`${label} did not decrypt to zstd`);
  return body;
}

/** Decrypts one base backup partition straight into the container's tmpfs (no copy in memory or on disk). */
async function decryptInto(
  container: string,
  home: string,
  file: string,
  name: string,
  label: string,
) {
  const gpgChild = gpgDecrypt(home, file);
  const sink = spawn(
    "docker",
    [
      "exec",
      "-i",
      container,
      "sh",
      "-c",
      'umask 077; mkdir -p "${1%/*}" && cat > "$1"',
      "sh",
      `${RESTORE}/${name}`,
    ],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  let head = Buffer.alloc(0);
  let size = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (head.length < 4) head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
      size += chunk.length;
      done(size > MAX_DATA_PLAIN ? new Error("too large") : null, chunk);
    },
  });
  gpgChild.stderr.resume();
  const piped = pipeline(gpgChild.stdout, new LiteralBody(), tap, sink.stdin).then(
    () => true,
    () => false,
  );
  const [g, d, ok] = await Promise.all([exited(gpgChild), exited(sink), piped]);
  if (g !== 0) fail(`gpg could not decrypt ${label}`);
  if (size > MAX_DATA_PLAIN) fail(`${label} decrypts to more than ${String(MAX_DATA_PLAIN)} bytes`);
  if (!ok) fail(`${label} is not a single OpenPGP literal data packet`);
  if (head.toString("hex") !== ZSTD_MAGIC) fail(`${label} did not decrypt to zstd`);
  if (d !== 0) fail(`${label} could not be copied into the scratch container (tmpfs full?)`);
}

function dx(args: string[], timeoutMs: number, input?: string): SpawnSyncReturns<string> {
  return spawnSync("docker", ["exec", ...args], {
    input,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 4 * MIB,
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function verifyPitr(o: PitrOptions): Promise<PitrResult> {
  const log = o.log ?? (() => {});
  const container = `moz-verify-${o.env}-pitr`;
  const volume = o.intoVolume ? restoreVolume(o.env) : undefined;
  const PGDATA = volume ? DATA_ROOT : SCRATCH_PGDATA;
  const until = o.target === "latest" ? new Date() : o.target;
  /** Set once this run has started filling the volume: only then may a failure remove it. */
  let filling = false;
  const dropVolume = () => {
    if (!volume || !filling) return;
    filling = false;
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
    spawnSync("docker", ["volume", "rm", volume], { stdio: "ignore" });
  };
  // Ctrl-C exits through withRun's handler: a half-filled volume must not be there for the next release to start on.
  process.once("exit", dropVolume);
  const result = await withRun("moz-backup-pitr-", [container], async (work, home) => {
    try {
      const { bucket } = o.constants;
      const s3 = new S3Client({
        endpoint: o.constants.endpoint,
        region: o.constants.region,
        forcePathStyle: true,
        credentials: o.credentials,
        ...S3_LIMITS,
      });
      const notAfter = new Date(until.getTime() + WAL_SLACK_MS);
      const { objects, overwritten } = oldestVersions(
        await listWalObjects(s3, bucket, `${o.env}/wal/`, o.constants.versioned, notAfter),
      );

      const { newest: sentinels, left } = sentinelsBefore(objects, o.env, until);
      if (left > 0) {
        log(
          `WARNING: ${String(sentinels.length + left)} base backups say they finished before ${until.toISOString()}: only the newest ${String(MAX_SENTINELS)} are looked at. wal-g makes about one a week: someone may have added them (RUNBOOK §6)`,
        );
      }
      const candidates: BaseCandidate[] = [];
      for (const v of sentinels) {
        const where = sentinelBase(v.key, o.env);
        const parsed = parseSentinel(await getText(s3, bucket, v, 64 * 1024));
        if (where && parsed) candidates.push({ ...parsed, ...where, lastModified: v.lastModified });
      }
      const chosen =
        chooseBase(candidates, until) ??
        fail(`no base backup under ${o.env}/wal/ finished before ${until.toISOString()}`);
      const archive = archiveRoot(o.env, chosen.folder);
      const added = addedToBase(objects, o.env, chosen.folder, chosen.base).size;
      if (added > 0) {
        log(
          `WARNING: ${String(added)} objects were added to base backup ${chosen.base} after it finished: left out. wal-g doesn't do that: someone used the host's backup token (RUNBOOK §6, §57)`,
        );
      }
      const selected = selectObjects(objects, o.env, chosen.folder, chosen.base, until);
      const bytes = selected.reduce((sum, s) => sum + s.size, 0);
      const walCount = selected.filter((s) => s.kind === "wal").length;
      log(`base backup ${chosen.base} in ${archive} (finished ${chosen.finish.toISOString()}), ${String(walCount)} WAL files, ${String(bytes)} bytes to fetch`); // prettier-ignore
      const gap = walGap(selected.filter((s) => s.kind === "wal").map((s) => s.name));
      if (gap)
        log(`WARNING: WAL segment ${gap} is missing from the archive: replay cannot pass it`);
      const tli = BASE.exec(chosen.base)?.[1] ?? "";
      const newer = newerWalElsewhere(objects, o.env, chosen.folder, tli, until);
      const lost = newer.map(
        (w) =>
          `${archiveRoot(o.env, w.folder)} holds ${String(w.segments)} newer WAL files${w.timeline ? ` of timeline ${w.timeline}` : ""} (uploaded ${w.from.toISOString()} to ${w.to.toISOString()}) that this base backup can't use: if the database still runs, 'sudo moz-backup wal-on ${o.env}' on its host (RUNBOOK §6)`,
      );
      // `seen`: the unpacked files named the same cluster, so a rebuild from a dump can't be the reason.
      const goesFurther = (h: HigherWal & { sameCluster: boolean }, seen = false) =>
        `${archiveRoot(o.env, h.folder)} holds WAL up to ${h.last}, ${h.last > h.own ? "further than" : "beside"} ${h.own} in the newest base backup's folder ${archive}${seen ? ", whose files are of the same database cluster" : ""}: expected for up to 35 days if this database was restored twice from one backup or went back to its old host${h.sameCluster ? "" : seen ? ", or an older Postgres image runs" : ", was rebuilt from a dump, or an older Postgres image runs"}; if not, that base backup may be a copy of an older one, made with the host's backup token (RUNBOOK §6 "goes further")`;
      const copies = mayBeCopy(
        higherWalElsewhere(objects, o.env, chosen.folder, until),
        newer,
        chosen.folder,
        candidates,
      ).map((h) => ({ ...h, line: goesFurther(h) }));
      const further = copies.map((h) => h.line);
      // To a time, Postgres itself fails when the folder's WAL ends too early; to the latest, nothing else would. A
      // base backup that may be a copy proves nothing at any time, but only the same cluster's WAL is reason enough to
      // fail. A lost host is still restored: both are named, now and in the result.
      const refused = [
        ...(o.target === "latest" ? lost : []),
        ...copies.filter((h) => h.sameCluster).map((h) => h.line),
      ];
      if (refused.length > 0 && !volume) fail(refused.join("; "));
      for (const line of [...lost, ...further]) log(`WARNING: ${line}`);
      const touched = overwritten.filter((k) => selected.some((s) => s.key === k));
      if (touched.length > 0) {
        log(
          `${String(touched.length)} of them have more than one version: the oldest of each is used`,
        );
      }

      const files = selected.map((_, i) => path.join(work, `obj-${String(i)}`));
      await pool(selected, 8, async (s, i) => {
        const first = await fetchTo(s3, bucket, s, files[i] ?? "");
        if (s.kind === "json") {
          try {
            JSON.parse(readFileSync(files[i] ?? "", "utf8"));
          } catch {
            fail(`${printable(s.key)} is not JSON`);
          }
        } else if (!isOpenPgp(first)) {
          // wal-g encrypts every data object: a plaintext one means encryption at rest is broken.
          fail(`${printable(s.key)} is not an OpenPGP message`);
        }
      });
      const listing = selected.findIndex((s) => s.name.endsWith("/files_metadata.json"));
      const missing =
        missingParts(JSON.parse(readFileSync(files[listing] ?? "", "utf8")), selected.map((s) => s.name)) ??
        fail(`the files_metadata.json of base backup ${chosen.base} lists no data partitions`); // prettier-ignore
      if (missing.length > 0) {
        fail(`base backup ${chosen.base} has no ${printable(missing[0] ?? "")}, which its files_metadata.json lists`); // prettier-ignore
      }
      log(`downloaded ${String(selected.length)} objects; every data object is OpenPGP ciphertext`);

      importPinnedKey(home, o.keyFile, o.constants.fingerprint);
      log(`private key ${o.constants.fingerprint} imported into a throwaway GNUPGHOME`);

      const {
        restore: restoreBytes,
        data: dataBytes,
        memory,
      } = scratchSizes(bytes, Math.min(chosen.uncompressedBytes, MAX_BYTES * 4));
      const tmpfs = (dir: string, opts: string) => [
        "--tmpfs",
        `${dir}:rw,noexec,nosuid,nodev,${opts}`,
      ];
      if (volume) {
        const known = spawnSync("docker", ["volume", "inspect", volume], { stdio: "ignore" });
        if (known.status === 0) {
          fail(
            `the volume ${volume} already exists: a restore only fills a new host's (RUNBOOK §14)`,
          );
        }
        // Compose's own labels, so `docker compose up` adopts it as the project's volume.
        const made = spawnSync(
          "docker",
          ["volume", "create", "--label", `com.docker.compose.project=moz-${o.env}`, "--label", "com.docker.compose.volume=pgdata", volume],
          { encoding: "utf8" },
        ); // prettier-ignore
        if (made.status !== 0) fail(`could not create the volume ${volume}`);
        filling = true;
      }
      const run = spawnSync(
        "docker",
        [
          "run", "-d", "--name", container, "--network", "none", "--read-only", "--cap-drop", "ALL",
          "--security-opt", "no-new-privileges:true", "--user", "999:999",
          "--memory", String(memory), "--memory-swap", String(memory), ...SCRATCH_LIMITS,
          ...(volume
            ? ["-v", `${volume}:${DATA_ROOT}`]
            : tmpfs(DATA_ROOT, `uid=999,gid=999,mode=0700,size=${String(dataBytes)}`)),
          ...tmpfs(RESTORE, `uid=999,gid=999,mode=0700,size=${String(restoreBytes)}`),
          ...tmpfs("/var/run/postgresql", "uid=999,gid=999,mode=0775,size=8m"),
          ...tmpfs("/tmp", "mode=1777,size=64m"),
          "--entrypoint", "sleep", o.image, "infinity",
        ], // prettier-ignore
        { encoding: "utf8", timeout: 120_000 },
      );
      if (run.status !== 0)
        fail(
          `the scratch container did not start: ${printable(run.stderr.trim().split("\n").at(-1) ?? "")}`,
        );

      // Base partitions first and one at a time: the first decryption is where pinentry asks for the passphrase.
      const order = selected.map((s, i) => ({ s, file: files[i] ?? "" }));
      for (const { s, file } of order.filter((x) => x.s.kind === "data")) {
        await decryptInto(container, home, file, s.name, printable(s.key));
      }
      // JSON and WAL as one tar stream into the tmpfs (thousands of small objects).
      const tar = spawn(
        "docker",
        ["exec", "-i", container, "tar", "-x", "-C", RESTORE, "-f", "-"],
        {
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      const tarState = { broken: false };
      tar.stdin.on("error", () => (tarState.broken = true));
      const put = async (entry: Buffer) => {
        if (tarState.broken) fail("the scratch container stopped taking files (tmpfs full?)");
        if (!tar.stdin.write(entry)) await once(tar.stdin, "drain");
      };
      const now = Date.now();
      await pool(
        order.filter((x) => x.s.kind !== "data"),
        4,
        async ({ s, file }) => {
          const body =
            s.kind === "json"
              ? readFileSync(file)
              : await decryptToBuffer(home, file, MAX_WAL_PLAIN, printable(s.key));
          await put(tarEntry(s.name, body, now));
        },
      );
      tar.stdin.end(Buffer.alloc(1024));
      if ((await exited(tar)) !== 0 || tarState.broken)
        fail("the WAL could not be copied into the scratch container");
      log("decrypted into the scratch container's tmpfs (no network, no key inside)");

      const walEnv = [
        "env",
        "-i",
        SAFE_PATH,
        "HOME=/tmp",
        `WALG_FILE_PREFIX=${RESTORE}/${archive.slice(0, -1)}`,
      ];
      const fetched = dx(
        [container, ...walEnv, "wal-g", "backup-fetch", PGDATA, chosen.base],
        30 * 60_000,
      );
      if (fetched.status !== 0) fail(`wal-g could not unpack base backup ${chosen.base}`);
      const { id, ran } = controlId(() => dx([container, ...walEnv, "pg_controldata", PGDATA], 30_000)); // prettier-ignore
      if (!ran) fail(`the control file of base backup ${chosen.base} was not read: the Docker call timed out or failed, twice`); // prettier-ignore
      if (id === "") fail(`base backup ${chosen.base} has no readable control file`);
      if (chosen.folder !== "" && id !== chosen.folder.split("-")[0]) {
        fail(
          `base backup ${chosen.base} is not from the database cluster its folder ${archive} names`,
        );
      }
      // `<env>/wal/` itself names no cluster, so the listing could only warn; the files say which one it is.
      const same = chosen.folder === "" ? copiesOfCluster(copies, id) : [];
      const seen = same.map((h) => goesFurther(h, true));
      if (seen.length > 0 && !volume) fail(seen.join("; "));
      for (const line of seen) log(`WARNING: ${line}`);
      const named = [...lost, ...copies.filter((h) => !same.includes(h)).map((h) => h.line), ...seen]; // prettier-ignore
      // Settings come from the image and the command line only: the restored auto.conf is emptied.
      const prep = dx([container, "sh", "-c", 'chmod 0700 "$1" && : > "$1/postgresql.auto.conf" && rm -f "$1/standby.signal" && touch "$1/recovery.signal"', "sh", PGDATA], 30_000); // prettier-ignore
      if (prep.status !== 0) fail("could not prepare the restored data directory");

      const settings = [
        // PG 17 image (infra/postgres/Dockerfile): its sample config, ident file and our pg_hba (peer only).
        "config_file=/usr/share/postgresql/postgresql.conf.sample",
        "hba_file=/etc/postgresql/pg_hba.conf",
        "ident_file=/usr/share/postgresql/17/pg_ident.conf.sample",
        "listen_addresses=",
        "unix_socket_directories=/var/run/postgresql",
        "shared_preload_libraries=",
        "session_preload_libraries=",
        "local_preload_libraries=",
        "archive_mode=off",
        "hot_standby=off",
        "logging_collector=off",
        "log_statement=none",
        "timezone=UTC",
        "log_timezone=UTC",
        'restore_command=wal-g wal-fetch "%f" "%p"',
        // The base backup's own timeline. By number, any timeline after the first needs its history file, which a host
        // rebuilt from a restore never archived (KI-287).
        "recovery_target_timeline=current",
        ...targetSettings(o.target),
      ];
      const start = dx(
        ["-d", container, ...walEnv, "sh", "-c", 'exec postgres "$@" >/tmp/pitr.log 2>&1', "sh", "-D", PGDATA, ...settings.flatMap((s) => ["-c", s])],
        30_000,
      ); // prettier-ignore
      if (start.status !== 0) fail("Postgres did not start in the scratch container");

      const serverLog = () =>
        dx([container, "tail", "-c", "1048576", "/tmp/pitr.log"], 15_000).stdout || "";
      const ready = o.readySeconds ?? 900;
      const deadline = Date.now() + ready * 1000;
      let seenUp = false;
      const begun = Date.now();
      for (;;) {
        const q = dx([...PSQL_ENV, container, "psql", "-X", "-A", "-t", "-d", "postgres", "-c", "SELECT pg_is_in_recovery()"], 15_000); // prettier-ignore
        if (q.status === 0 && q.stdout.trim() === "f") break;
        const up = dx([container, "test", "-e", `${PGDATA}/postmaster.pid`], 15_000).status === 0;
        seenUp ||= up;
        if (!up) {
          // A failed recovery can exit before the first look sees postmaster.pid: the log decides.
          const text = serverLog();
          if (seenUp || /(?:FATAL|PANIC):|database system is shut down/.test(text)) {
            fail(recoveryFailure(text, o.target));
          }
          if (Date.now() - begun > 60_000) {
            fail(
              "Postgres did not start in the scratch container (server log withheld: it can quote data)",
            );
          }
        }
        if (Date.now() > deadline)
          fail(`recovery did not reach the target within ${String(ready)} s`);
        await sleep(1000);
      }
      const text = serverLog();
      const end = o.target === "latest" ? replayedTo(text, chosen.finish) : null;
      const stop =
        (o.target === "latest" ? end?.at : stoppedAt(text)) ??
        fail("recovery promoted without reporting where it stopped");
      const ended = end ? replayEnd(end) : { stoppedAt: stop.toISOString() };
      const checks = end
        ? latestChecks(chosen.base, walCount, end, chosen.finish)
        : [
            `pitr|pass|base ${chosen.base} + ${String(walCount)} WAL files replayed to ${o.target === "latest" ? o.target : o.target.toISOString()}; stopped at a commit at ${stop.toISOString()}`,
          ];
      log(checks[0] ?? "");
      checks.push(...named.map((line) => `wal_folder|warn|${line}`));

      const sql = readFileSync(path.join(o.repoRoot, "infra", "backup", "checks.sql"), "utf8");
      const r = dx(
        ["-i", ...PSQL_ENV, container, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "moz"],
        10 * 60_000,
        sql,
      );
      checks.push(
        ...r.stdout
          .split("\n")
          .map(printable)
          .filter((l) => /^[a-z_]+\|pass\|/.test(l)),
      );
      let testOutput: string | undefined;
      if (o.testQuery) {
        testOutput = dx([...PSQL_ENV, container, "psql", "-X", "-A", "-t", "-d", o.testQuery.db, "-c", o.testQuery.sql], 60_000).stdout.trim(); // prettier-ignore
      }
      if (r.status !== 0) {
        return { ok: false, checks, error: printable(failureReason(r.stderr || "", r.status)), ...ended, testOutput }; // prettier-ignore
      }
      if (!checks.at(-1)?.startsWith("all|pass|")) {
        return { ok: false, checks, error: "checks.sql did not report a pass", ...ended, testOutput }; // prettier-ignore
      }
      if (volume) {
        // A clean shutdown checkpoint: the Compose Postgres starts on it without crash recovery.
        const stopped = dx([container, "pg_ctl", "-D", PGDATA, "-m", "fast", "-w", "-t", "120", "stop"], 150_000); // prettier-ignore
        if (stopped.status !== 0) fail("the restored Postgres did not shut down cleanly");
        log(`the restored cluster is in the volume ${volume}`);
      }
      return { ok: true, checks, ...ended, testOutput };
    } catch (e) {
      return asResult(e);
    }
  });
  if (result.ok) filling = false;
  else dropVolume();
  process.removeListener("exit", dropVolume);
  return result;
}
