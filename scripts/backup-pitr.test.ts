import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ListObjectsV2Command, ListObjectVersionsCommand } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import {
  BASE_SLACK_MS,
  baseFile,
  chooseBase,
  higherWalElsewhere,
  inArchive,
  lastReplayed,
  latestChecks,
  listWalObjects,
  LiteralBody,
  MAX_JSON_BYTES,
  MAX_LISTED,
  MAX_PAGES,
  MAX_SENTINELS,
  mayBeCopy,
  controlId,
  copiesOfCluster,
  missingParts,
  newerWalElsewhere,
  oldestVersions,
  parseSentinel,
  pgTime,
  recoveryFailure,
  replayedTo,
  replayEnd,
  restoreVolume,
  SCRATCH_LIMITS,
  scratchSizes,
  selectObjects,
  sentinelBase,
  sentinelsBefore,
  stoppedAt,
  targetSettings,
  tarHeader,
  type Version,
  WAL_SLACK_MS,
  walFile,
  walGap,
} from "./backup-pitr";
import { parseArgs } from "./backup-verify";

const BASE = "base_000000010000000000000005";
const target = new Date("2026-11-16T08:30:24Z");
const at = (offsetMs: number) => new Date(target.getTime() + offsetMs);
const v = (key: string, lastModified = at(-60_000), size = 100): Version => ({
  key,
  size,
  lastModified,
});
const baseObjects = (env = "staging", base = BASE): Version[] => [
  v(`${env}/wal/basebackups_005/${base}_backup_stop_sentinel.json`),
  v(`${env}/wal/basebackups_005/${base}/metadata.json`),
  v(`${env}/wal/basebackups_005/${base}/files_metadata.json`),
  v(`${env}/wal/basebackups_005/${base}/tar_partitions/part_001.tar.zst`),
  v(`${env}/wal/basebackups_005/${base}/tar_partitions/backup_label.tar.zst`),
  v(`${env}/wal/basebackups_005/${base}/tar_partitions/pg_control.tar.zst`),
  v(`${env}/wal/wal_005/${base.slice(5)}.zst`),
];
const asMap = (list: Version[]) => new Map(list.map((x) => [x.key, x]));

describe("[P5-12] restoring a lost host's database (step K): pure parts", () => {
  it("[P5-12] replays to a time, or to the end of the archive when the target is latest", () => {
    expect(targetSettings(target)).toEqual([
      "recovery_target_time=2026-11-16 08:30:24.000+00",
      "recovery_target_inclusive=on",
      "recovery_target_action=promote",
    ]);
    expect(targetSettings("latest")).toEqual([]);
  });

  it("[P5-12] reads the newest replayed commit from the server log, only in UTC", () => {
    const line = "LOG:  last completed transaction was at log time 2026-12-23 01:14:59.812345+00";
    expect(lastReplayed(`x\n${line}\ny`)?.toISOString()).toBe("2026-12-23T01:14:59.812Z");
    expect(lastReplayed(line.replace("+00", "+05:30"))).toBeNull();
    expect(lastReplayed("LOG:  redo is not required")).toBeNull();
  });

  it("[W6 418] nothing committed since the base backup: the restore ends at the backup's own end time", () => {
    const finished = new Date("2026-12-23T02:10:00Z");
    const quiet =
      "LOG:  redo done at 0/5000110 system usage: CPU: user: 0.00 s\nLOG:  selected new timeline ID: 2\nLOG:  archive recovery complete";
    expect(replayedTo(quiet, finished)).toEqual({ at: finished, commit: false });
    const line = "LOG:  last completed transaction was at log time 2026-12-23 03:14:59+00";
    expect(replayedTo(`${quiet}\n${line}`, finished)).toEqual({
      at: new Date("2026-12-23T03:14:59Z"),
      commit: true,
    });
    // A commit in a form we can't read, a replay that didn't end, or none at all: still an error, not a pass.
    expect(replayedTo(`${quiet}\n${line.replace("+00", "+05:30")}`, finished)).toBeNull();
    expect(replayedTo(quiet.replace("archive recovery complete", ""), finished)).toBeNull();
    expect(replayedTo("LOG:  redo is not required", finished)).toBeNull();
  });

  it("[W6 418] a restore that found no commit says only that, and warns that the archive may have stopped", () => {
    const at = new Date("2026-12-23T02:10:00Z");
    const [pass, warn, ...rest] = latestChecks("base_1", 3, { at, commit: false }, at);
    expect(pass).toBe(
      "pitr|pass|base base_1 + 3 WAL files replayed to the end of the archive; no commit in the archived WAL after the base backup, which ended at 2026-12-23T02:10:00.000Z",
    );
    expect(warn).toMatch(/^pitr\|warn\|.*on a database in use, the archive stopped/);
    expect(rest).toEqual([]);
    const earlier = new Date("2026-12-23T02:09:00Z");
    expect(latestChecks("base_1", 3, { at, commit: true }, earlier)).toEqual([
      "pitr|pass|base base_1 + 3 WAL files replayed to the end of the archive; last commit at 2026-12-23T02:10:00.000Z",
    ]);
    // [P5-14] A commit made while the base backup ran doesn't hide that the archive stopped after it.
    const during = latestChecks(
      "base_1",
      3,
      { at, commit: true },
      new Date("2026-12-23T02:11:00Z"),
    );
    expect(during[0]).toMatch(/last commit at .*, while the base backup was still running$/);
    expect(during.slice(1)).toEqual([warn]);
    // No "last commit" for the callers (restore-host, the rehearsal's RPO) either.
    expect(replayEnd({ at, commit: false })).toEqual({ noCommitSince: at.toISOString() });
    expect(replayEnd({ at, commit: true })).toEqual({ stoppedAt: at.toISOString() });
  });

  it("[P5-12] an unreached target is only an error when there was a target", () => {
    const text = "FATAL:  recovery ended before configured recovery target was reached";
    expect(recoveryFailure(text, target)).toMatch(/^the archived WAL ends before /);
    expect(recoveryFailure(text, "latest")).toMatch(/^the point-in-time recovery stopped/);
  });

  it("[P5-12] names the first missing WAL segment, across a log number too", () => {
    const seg = (log: string, s: string) =>
      `staging/wal/wal_005/00000001000000${log}000000${s}.zst`;
    expect(walGap([seg("00", "05"), seg("00", "07"), seg("00", "06")])).toBeNull();
    expect(walGap([seg("00", "05"), seg("00", "08"), seg("00", "06")])).toBe(
      "000000010000000000000007",
    );
    expect(walGap([seg("00", "FE"), seg("01", "00")])).toBe("0000000100000000000000FF");
    expect(walGap([seg("00", "FF"), seg("01", "00")])).toBeNull();
    expect(walGap([])).toBeNull();
    expect(walGap(["staging/wal/wal_005/000000010000000000000005.00000028.backup.zst"])).toBeNull();
  });

  it("[P5-12] fills only the environment's own Compose volume", () => {
    expect(restoreVolume("staging")).toBe("moz-staging_pgdata");
    expect(restoreVolume("production")).toBe("moz-production_pgdata");
  });
});

describe("[P5-12] one WAL folder per wal-on (step H, C-232 M3)", () => {
  const F1 = "7588261234567890123-20261224T190000Z";
  const F2 = "7588261234567890123-20261225T030000Z";
  const inFolder = (folder: string, list: Version[]) =>
    list.map((x) => ({ ...x, key: x.key.replace("staging/wal/", `staging/wal/${folder}/`) }));

  it("[P5-12] reads both layouts; anything else under <env>/wal/ is not part of an archive", () => {
    expect(inArchive("staging/wal/wal_005/x", "staging")).toEqual({ folder: "", rest: "wal_005/x" }); // prettier-ignore
    expect(inArchive(`staging/wal/${F1}/wal_005/x`, "staging")).toEqual({ folder: F1, rest: "wal_005/x" }); // prettier-ignore
    expect(sentinelBase(`staging/wal/${F1}/basebackups_005/${BASE}_backup_stop_sentinel.json`, "staging")).toEqual({ folder: F1, base: BASE }); // prettier-ignore
    for (const bad of [
      `production/wal/${F1}/wal_005/x`,
      "staging/wal/.lock-canary-2026-12-24",
      "staging/wal/7588261234567890123/wal_005/x",
      "staging/wal/758826-20261224T190000Z/wal_005/x",
      `staging/wal/../${F1}/wal_005/x`,
      `staging/wal/${F1}/../wal_005/x`,
      `staging/wal/${F1}/${F2}/wal_005/x`,
    ]) {
      expect(inArchive(bad, "staging"), bad).toBeNull();
    }
  });

  it("[P5-12] takes the base backup's files and WAL only from its own folder, under that folder's name", () => {
    const other = v("staging/wal/wal_005/000000010000000000000006.zst");
    const list = [
      ...baseObjects(),
      other,
      ...inFolder(F1, baseObjects()),
      ...inFolder(F2, [other]),
    ];
    const names = selectObjects(asMap(list), "staging", F1, BASE, target).map((s) => s.name);
    expect(names).toHaveLength(baseObjects().length);
    expect(names.every((n) => n.startsWith(`staging/wal/${F1}/`))).toBe(true);
    const old = selectObjects(asMap(list), "staging", "", BASE, target).map((s) => s.name);
    expect(old).toHaveLength(baseObjects().length + 1);
    expect(old.some((n) => n.includes(F1) || n.includes(F2))).toBe(false);
    // The same segment in another folder doesn't stand in for a missing one.
    const short = list.filter((x) => x.key !== `staging/wal/${F1}/wal_005/${BASE.slice(5)}.zst`);
    expect(() => selectObjects(asMap(short), "staging", F1, BASE, target)).toThrow(/000000010000000000000005\.zst is missing/); // prettier-ignore
  });

  it("[P5-12] names newer WAL in another folder, and nothing when the chosen folder has the newest", () => {
    const seg = (folder: string, n: number, ms: number) =>
      v(`staging/wal/${folder === "" ? "" : `${folder}/`}wal_005/00000001000000000000000${String(n)}.zst`, at(ms)); // prettier-ignore
    const list = asMap([
      seg("", 5, -90_000),
      seg(F1, 6, -60_000),
      seg(F2, 7, -30_000),
      seg(F2, 8, -10_000),
      seg(F2, 9, 5_000),
      v(`staging/wal/${F2}/wal_005/00000002.history.zst`, at(-1_000)),
    ]);
    expect(newerWalElsewhere(list, "staging", F1, "00000001", target)).toEqual([
      { folder: F2, segments: 2, from: at(-30_000), to: at(-10_000) },
    ]);
    expect(newerWalElsewhere(list, "staging", F2, "00000001", target)).toEqual([]);
    expect(newerWalElsewhere(list, "staging", "", "00000001", at(-70_000))).toEqual([]);
    expect(newerWalElsewhere(list, "production", "", "00000001", target)).toEqual([]);
  });

  it("[P5-12] names newer WAL of another timeline in the same folder (a restore on the same host, no base backup since)", () => {
    const seg = (tli: string, n: number, ms: number) =>
      v(`staging/wal/${F1}/wal_005/0000000${tli}000000000000000${String(n)}.zst`, at(ms));
    const list = asMap([
      seg("1", 5, -90_000),
      seg("1", 6, -60_000),
      seg("2", 6, -50_000),
      seg("2", 7, -20_000),
      seg("2", 8, 5_000), // after the target
      v(`staging/wal/${F1}/wal_005/00000002.history.zst`, at(-55_000)),
    ]);
    expect(newerWalElsewhere(list, "staging", F1, "00000001", target)).toEqual([
      { folder: F1, timeline: "00000002", segments: 2, from: at(-50_000), to: at(-20_000) },
    ]);
    // The base backup `wal-on` (or Sunday) takes after the restore is on timeline 2: nothing is lost any more.
    expect(newerWalElsewhere(list, "staging", F1, "00000002", target)).toEqual([]);
    // A restore to a time before the new timeline loses nothing either.
    expect(newerWalElsewhere(list, "staging", F1, "00000001", at(-55_000))).toEqual([]);
    // Timeline 2 is newer than timeline 1's last segment, also when the other folder is compared.
    const moved = asMap([...list.values(), v(`staging/wal/${F2}/wal_005/000000020000000000000007.zst`, at(-55_000))]); // prettier-ignore
    expect(newerWalElsewhere(moved, "staging", F1, "00000001", target).map((w) => w.folder)).toEqual([F1, F2]); // prettier-ignore
  });

  describe("[P5-12] a copy of an older base backup and its first WAL under a newer folder name", () => {
    const seg = (folder: string, name: string, ms: number) =>
      v(`staging/wal/${folder === "" ? "" : `${folder}/`}wal_005/${name}.zst`, at(ms));
    const s1 = (n: number) => `0000000100000000000000${n.toString(16).toUpperCase().padStart(2, "0")}`; // prettier-ignore
    const higher = (list: Version[], folder: string, until = target) =>
      higherWalElsewhere(asMap(list), "staging", folder, until);

    it("[P5-12] names the folder whose WAL goes further, though every file of it was uploaded earlier", () => {
      const genuine = [seg(F1, s1(5), -90_000), seg(F1, s1(0x30), -60_000)];
      const copy = [seg(F2, s1(5), -30_000), seg(F2, s1(6), -29_000)];
      const list = [...genuine, ...copy];
      // By upload time alone nothing is newer than the copy: a restore to the latest was older in silence.
      expect(newerWalElsewhere(asMap(list), "staging", F2, "00000001", target)).toEqual([]);
      expect(higher(list, F2)).toEqual([{ folder: F1, last: s1(0x30), own: s1(6) }]);
      // The genuine folder is the furthest: nothing to say when it is the one chosen.
      expect(higher(list, F1)).toEqual([]);
      // Elsewhere only what was there by the target counts; the chosen folder's first segment may come just after it.
      expect(higher(list, F2, at(-70_000))).toEqual([]);
    });

    it("[P5-12] a folder without a cluster id (WAL from before the folders) counts, on either side; another cluster doesn't", () => {
      const other = "7588269999999999999-20261224T200000Z";
      const list = [seg("", s1(0x30), -90_000), seg(F2, s1(6), -30_000), seg(other, s1(0x40), -80_000)]; // prettier-ignore
      expect(higher(list, F2)).toEqual([{ folder: "", last: s1(0x30), own: s1(6) }]);
      const into = [seg(F1, s1(0x30), -90_000), seg("", s1(6), -30_000)];
      expect(higher(into, "")).toEqual([{ folder: F1, last: s1(0x30), own: s1(6) }]);
    });

    it("[P5-12] a later timeline is further than any segment of an earlier one (wal-on after a restore is no copy)", () => {
      const t2 = (n: number) => s1(n).replace(/^00000001/, "00000002");
      const afterRestore = [seg(F1, s1(0x30), -90_000), seg(F2, t2(0x10), -30_000)];
      expect(higher(afterRestore, F2)).toEqual([]);
      const copyOfOld = [seg(F1, t2(0x10), -90_000), seg(F2, s1(0x30), -30_000)];
      expect(higher(copyOfOld, F2)).toEqual([{ folder: F1, last: t2(0x10), own: s1(0x30) }]);
    });

    const suspects = (list: Version[], folder: string, bases: string[]) =>
      mayBeCopy(
        higher(list, folder),
        newerWalElsewhere(asMap(list), "staging", folder, "00000001", target),
        folder,
        bases.map((f) => ({ folder: f })),
      ).map((h) => [h.folder, h.sameCluster]);

    it("[P5-12] a copy is still named while the database goes on archiving to the folder it was copied from", () => {
      const list = [seg(F1, s1(5), -90_000), seg(F2, s1(5), -30_000), seg(F1, s1(0x30), -10_000)];
      expect(newerWalElsewhere(asMap(list), "staging", F2, "00000001", target)).toHaveLength(1);
      expect(suspects(list, F2, [F1, F2])).toEqual([[F1, true]]);
      // The older folder's own base backups have aged out: a wal-on never goes back to an older folder.
      expect(suspects(list, F2, [F2])).toEqual([[F1, true]]);
      // The copy went into the older folder: the newer one has a base backup of its own, which should have been chosen.
      const into = [seg(F2, s1(5), -90_000), seg(F1, s1(6), -30_000), seg(F2, s1(0x30), -10_000)];
      expect(suspects(into, F1, [F1, F2])).toEqual([[F2, true]]);
    });

    it("[P5-12] a wal-on whose base backup failed or isn't finished yet is no copy: only its newer WAL is named", () => {
      const list = [seg(F1, s1(5), -90_000), seg(F2, s1(6), -30_000)];
      expect(newerWalElsewhere(asMap(list), "staging", F1, "00000001", target)).toHaveLength(1);
      expect(suspects(list, F1, [F1])).toEqual([]);
      // One late upload to the chosen folder must not hide the newer folder altogether.
      expect(suspects([...list, seg(F1, s1(4), -20_000)], F1, [F1])).toEqual([[F2, true]]);
    });

    it("[P5-12] a folder that names no cluster may be another database's (rebuilt from a dump): never sure", () => {
      expect(suspects([seg("", s1(0x30), -90_000), seg(F2, s1(6), -30_000)], F2, ["", F2])).toEqual([["", false]]); // prettier-ignore
      expect(suspects([seg(F1, s1(0x30), -90_000), seg("", s1(6), -30_000)], "", ["", F1])).toEqual([[F1, false]]); // prettier-ignore
    });

    it("[P5-14] chosen in <env>/wal/ itself, every folder with a cluster id is compared, whatever it or the copy holds", () => {
      const copy = [seg("", s1(5), -30_000), seg("", s1(6), -29_000)];
      // The database goes on archiving to the folder whose base backups' sentinels are gone.
      const busy = [seg(F1, s1(5), -90_000), ...copy, seg(F1, s1(0x30), -10_000)];
      expect(suspects(busy, "", [""])).toEqual([[F1, false]]);
      // A made-up file with a high number beside the copy.
      const madeUp = [seg(F1, s1(0x30), -90_000), ...copy, seg("", s1(0xf0), -28_000)];
      expect(suspects(madeUp, "", [""])).toEqual([[F1, false]]);
    });

    it("[P5-14] a copy put into <env>/wal/ itself is known by its cluster id: a proof fails on that folder", () => {
      const copies = [F1, "", F2].map((folder) => ({ folder, last: s1(0x30), own: s1(6) }));
      const id = F1.split("-")[0] ?? "";
      expect(copiesOfCluster(copies, id).map((c) => c.folder)).toEqual([F1, F2]);
      // Another database's WAL (rebuilt from a dump), and a folder that names no cluster, stay a warning.
      expect(copiesOfCluster(copies, "7000000000000000009")).toEqual([]);
      expect(copiesOfCluster(copies, "")).toEqual([]);
    });
  });
});

describe("[P5-14] the cluster id of an unpacked base backup (pg_controldata)", () => {
  const good = { status: 0, stdout: "x: 1\nDatabase system identifier:           7000000000000000001\n", stderr: "" }; // prettier-ignore
  const unreadable = { status: 1, stdout: "", stderr: "pg_controldata: error: could not read file\n" }; // prettier-ignore
  const timedOut = { status: null, stdout: "", stderr: "" };
  const dropped = { status: 1, stdout: "", stderr: "Error response from daemon: EOF\n" };
  const read = (...runs: (typeof good | typeof timedOut)[]) => {
    let calls = 0;
    const result = controlId(() => runs[Math.min(calls++, runs.length - 1)] ?? good);
    return { ...result, calls };
  };

  it("[P5-14] an answer is taken at once, whether it names the cluster or the file can't be read", () => {
    expect(read(good)).toEqual({ id: "7000000000000000001", ran: true, calls: 1 });
    expect(read(unreadable)).toEqual({ id: "", ran: true, calls: 1 });
    expect(read({ ...good, stdout: "nothing" })).toEqual({ id: "", ran: true, calls: 1 });
  });

  it("[P5-14] a timeout or a dropped Docker call is tried once more, and is not called an unreadable file", () => {
    for (const broken of [timedOut, dropped]) {
      expect(read(broken, good)).toEqual({ id: "7000000000000000001", ran: true, calls: 2 });
      expect(read(broken, unreadable)).toEqual({ id: "", ran: true, calls: 2 });
      expect(read(broken)).toEqual({ id: "", ran: false, calls: 2 });
    }
  });
});

describe("[P5-12] objects someone with the host's backup token added to the bucket", () => {
  const dir = `staging/wal/basebackups_005/${BASE}`;
  const late = at(-60_000 + BASE_SLACK_MS + 1_000);
  const names = (list: Version[]) =>
    selectObjects(asMap(list), "staging", "", BASE, target).map((s) => s.name);

  it("[P5-12] an object added to a base backup's folder after its stop sentinel is left out, whatever its name", () => {
    const planted = ["x.json", "tar_partitions/part_999.tar.zst", "tar_partitions/junk"].map((n) =>
      v(`${dir}/${n}`, late),
    );
    expect(names([...baseObjects(), ...planted])).toEqual(names(baseObjects()));
  });

  it("[P5-12] an unknown object from before the sentinel still fails; the clocks may differ by a few seconds", () => {
    const within = at(-60_000 + BASE_SLACK_MS);
    for (const when of [at(-61_000), within])
      expect(() => names([...baseObjects(), v(`${dir}/x.json`, when)])).toThrow(/unexpected object in base backup/); // prettier-ignore
    const own = baseObjects().map((x) => (x.key === `${dir}/metadata.json` ? { ...x, lastModified: within } : x)); // prettier-ignore
    expect(names(own)).toEqual(names(baseObjects()));
  });

  it("[P5-12] an added object never stands in for a missing one: the base backup stays incomplete", () => {
    for (const [file, message] of [
      ["tar_partitions/pg_control.tar.zst", /pg_control\.tar\.zst is missing from the archive/],
      ["files_metadata.json", /files_metadata\.json is missing from the archive/],
      ["metadata.json", /\/metadata\.json is missing from the archive/],
      ["tar_partitions/part_001.tar.zst", /has no data partition/],
    ] as const) {
      const list = baseObjects().map((x) => (x.key === `${dir}/${file}` ? { ...x, lastModified: late } : x)); // prettier-ignore
      expect(() => names(list), file).toThrow(message);
    }
    const noSentinel = baseObjects().filter((x) => !x.key.endsWith("_sentinel.json"));
    expect(() => names(noSentinel)).toThrow(/stop_sentinel\.json is missing from the archive/);
    const noTime = baseObjects().map((x) => (x.key.includes("part_001") ? { ...x, lastModified: undefined } : x)); // prettier-ignore
    expect(() => names(noTime)).toThrow(/no upload time/);
  });

  it("[P5-12] names the partitions wal-g listed that were not selected (wal-g itself restores without them)", () => {
    const have = names(baseObjects());
    const sets = (...tars: string[]) => ({ TarFileSets: Object.fromEntries(tars.map((t) => [t, ["/base/1"]])) }); // prettier-ignore
    expect(missingParts(sets("part_001.tar.zst", "backup_label.tar.zst"), have)).toEqual([]);
    expect(missingParts(sets("part_001.tar.zst", "part_002.tar.zst"), have)).toEqual([
      "part_002.tar.zst",
    ]);
    for (const none of [
      null,
      [],
      {},
      { TarFileSets: null },
      { TarFileSets: {} },
      { TarFileSets: [] },
    ])
      // prettier-ignore
      expect(missingParts(none, have)).toBeNull();
  });

  it("[P5-12] 10,000 made-up partition names are checked at once, not one by one against every file", () => {
    const part = (n: number) => `part_${String(n)}.tar.zst`;
    const have = Array.from({ length: 20_000 }, (_, i) => `${dir}/tar_partitions/${part(i)}`);
    const sets = { TarFileSets: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [part(15_000 + i), []])) }; // prettier-ignore
    // CPU time, not the clock: a busy laptop's other test workers don't count (KI-396).
    const begun = process.cpuUsage();
    expect(missingParts(sets, have)).toHaveLength(5_000);
    const { user, system } = process.cpuUsage(begun);
    // About 5 ms with a set; comparing every pair took many seconds.
    expect((user + system) / 1_000).toBeLessThan(1_000);
  });

  it("[P5-12] a JSON file over the limit is refused from its listed size, before anything is downloaded", () => {
    const sized = (size: number) =>
      baseObjects().map((x) => (x.key.endsWith("/files_metadata.json") ? { ...x, size } : x));
    expect(() => names(sized(MAX_JSON_BYTES + 1))).toThrow(/files_metadata\.json is larger than 1048576 bytes/); // prettier-ignore
    expect(names(sized(MAX_JSON_BYTES))).toEqual(names(baseObjects()));
  });

  const sentinel = (n: number, when: Date) =>
    v(`staging/wal/basebackups_005/base_00000001${n.toString(16).toUpperCase().padStart(16, "0")}_backup_stop_sentinel.json`, when); // prettier-ignore

  it("[P5-12] sentinels added after the target never push out the genuine one", () => {
    const planted = Array.from({ length: MAX_SENTINELS + 50 }, (_, i) => sentinel(1000 + i, at(1_000 + i))); // prettier-ignore
    const genuine = sentinel(5, at(-60_000));
    const noTime = { ...sentinel(6, at(0)), lastModified: undefined };
    const got = sentinelsBefore(asMap([...planted, genuine, noTime]), "staging", target);
    expect(got).toEqual({ newest: [genuine], left: 0 });
  });

  it("[P5-12] more sentinels from before the target than are read are counted, never dropped in silence", () => {
    const planted = Array.from({ length: MAX_SENTINELS }, (_, i) => sentinel(1000 + i, at(-30_000 - i))); // prettier-ignore
    const got = sentinelsBefore(asMap([...planted, sentinel(5, at(-60_000))]), "staging", target);
    expect(got.newest).toHaveLength(MAX_SENTINELS);
    expect(got.newest[0]?.lastModified).toEqual(at(-30_000));
    expect(got.left).toBe(1);
  });

  it("[P5-12] a sentinel added before the target without a base backup of its own fails the run, it is never restored from", () => {
    const planted = sentinel(1000, at(-1_000));
    const base = sentinelBase(planted.key, "staging")?.base ?? "";
    expect(() => selectObjects(asMap([...baseObjects(), planted]), "staging", "", base, target)).toThrow(/is missing from the archive/); // prettier-ignore
  });
});

describe("[P0-15] backup:verify --wal pure parts", () => {
  it("[P0-15] takes the oldest version of each key and names the keys that were overwritten", () => {
    const { objects, overwritten } = oldestVersions([
      { key: "a", versionId: "2", size: 9, lastModified: at(5_000) },
      { key: "a", versionId: "1", size: 7, lastModified: at(0) },
      { key: "b", versionId: "1", size: 3, lastModified: at(0) },
    ]);
    expect(objects.get("a")?.versionId).toBe("1");
    expect(overwritten).toEqual(["a"]);
  });

  it("[P0-15] recognises only this environment's stop sentinels", () => {
    expect(sentinelBase(`staging/wal/basebackups_005/${BASE}_backup_stop_sentinel.json`, "staging")).toEqual({ folder: "", base: BASE }); // prettier-ignore
    expect(sentinelBase(`production/wal/basebackups_005/${BASE}_backup_stop_sentinel.json`, "staging")).toBeNull(); // prettier-ignore
    expect(sentinelBase(`staging/wal/basebackups_005/base_../x_backup_stop_sentinel.json`, "staging")).toBeNull(); // prettier-ignore
  });

  it("[P0-15] reads FinishTime and UncompressedSize from a sentinel; anything else is not one", () => {
    expect(parseSentinel('{"FinishTime":"2026-11-16T08:30:21.56209Z","UncompressedSize":53955222}')).toEqual({ finish: new Date("2026-11-16T08:30:21.562Z"), uncompressedBytes: 53955222 }); // prettier-ignore
    expect(parseSentinel('{"FinishTime":"2026-11-16T08:30:21Z","UncompressedSize":-1}')?.uncompressedBytes).toBe(0); // prettier-ignore
    for (const bad of ["", "null", "[]", '{"FinishTime":5}', '{"FinishTime":"soon"}']) {
      expect(parseSentinel(bad)).toBeNull();
    }
  });

  it("[P0-15] chooses the newest base backup that finished and was uploaded before the target", () => {
    const c = (base: string, finish: number, uploaded: number | null) => ({
      folder: "",
      base,
      finish: at(finish),
      uncompressedBytes: 0,
      lastModified: uploaded === null ? undefined : at(uploaded),
    });
    expect(chooseBase([c("old", -9e6, -9e6), c("new", -60_000, -59_000)], target)?.base).toBe("new"); // prettier-ignore
    // A sentinel claiming an early finish but uploaded after the target is not trusted.
    expect(chooseBase([c("old", -9e6, -9e6), c("liar", -60_000, 5_000)], target)?.base).toBe("old"); // prettier-ignore
    expect(chooseBase([c("after", 1_000, 2_000)], target)).toBeNull();
    expect(chooseBase([c("no-time", -60_000, null)], target)).toBeNull();
  });

  it("[P0-15] base backup files come from a fixed list; local names are built, never copied", () => {
    expect(baseFile("tar_partitions/part_001.tar.zst")).toEqual({ kind: "data", name: "tar_partitions/part_001.tar.zst" }); // prettier-ignore
    expect(baseFile("tar_partitions/pg_control.tar.zst")?.kind).toBe("data");
    expect(baseFile("metadata.json")?.kind).toBe("json");
    for (const bad of ["../../etc/passwd", "tar_partitions/part_1.tar.zst/..", "tar_partitions\\..\\x", "x.json", "tar_partitions/part_x.tar.zst"]) {
      expect(baseFile(bad), bad).toBeNull();
    } // prettier-ignore
    expect(walFile("000000010000000000000005.zst")).toEqual({ tli: "00000001", segno: "0000000000000005", name: "000000010000000000000005.zst" }); // prettier-ignore
    expect(walFile("000000010000000000000005.00000028.backup.zst")?.segno).toBe("0000000000000005");
    for (const bad of ["00000002.history.zst", "000000010000000000000005.partial.zst", "../000000010000000000000005.zst", "000000010000000000000005.zst.x"]) {
      expect(walFile(bad), bad).toBeNull();
    } // prettier-ignore
  });

  it("[P0-15] selects the base backup and its timeline's WAL from the start segment to 30 min after the target", () => {
    const list = [
      ...baseObjects(),
      v("staging/wal/wal_005/000000010000000000000004.zst"), // before the base: not needed
      v("staging/wal/wal_005/000000010000000000000006.zst", at(60_000)),
      v("staging/wal/wal_005/000000010000000000000007.zst", at(WAL_SLACK_MS + 1_000)), // too late
      v("staging/wal/wal_005/000000020000000000000006.zst"), // another timeline
      v("staging/wal/wal_005/00000002.history.zst"),
      v("staging/wal/wal_005/../evil.zst"),
      v(
        "staging/wal/basebackups_005/base_000000010000000000000003/tar_partitions/part_001.tar.zst",
      ),
      v("production/wal/wal_005/000000010000000000000006.zst"),
    ];
    const names = selectObjects(asMap(list), "staging", "", BASE, target).map((s) => s.name);
    expect(names).toEqual([
      `staging/wal/basebackups_005/${BASE}/files_metadata.json`,
      `staging/wal/basebackups_005/${BASE}/metadata.json`,
      `staging/wal/basebackups_005/${BASE}/tar_partitions/backup_label.tar.zst`,
      `staging/wal/basebackups_005/${BASE}/tar_partitions/part_001.tar.zst`,
      `staging/wal/basebackups_005/${BASE}/tar_partitions/pg_control.tar.zst`,
      `staging/wal/basebackups_005/${BASE}_backup_stop_sentinel.json`,
      "staging/wal/wal_005/000000010000000000000005.zst",
      "staging/wal/wal_005/000000010000000000000006.zst",
    ]);
  });

  it("[P0-15] fails on an unknown object inside the base backup, a missing start segment or pg_control, or too much", () => {
    const sel = (list: Version[]) => () => selectObjects(asMap(list), "staging", "", BASE, target);
    expect(sel([...baseObjects(), v(`staging/wal/basebackups_005/${BASE}/tar_partitions/../../x`)])).toThrow(/unexpected object in base backup/); // prettier-ignore
    expect(sel(baseObjects().filter((x) => !x.key.includes("wal_005")))).toThrow(/000000010000000000000005\.zst is missing/); // prettier-ignore
    expect(sel(baseObjects().filter((x) => !x.key.includes("pg_control")))).toThrow(/pg_control\.tar\.zst is missing/); // prettier-ignore
    expect(sel(baseObjects().filter((x) => !x.key.includes("part_")))).toThrow(/has no data partition/); // prettier-ignore
    expect(sel([...baseObjects(), { key: "staging/wal/wal_005/000000010000000000000006.zst", size: 1 }])).toThrow(/no upload time/); // prettier-ignore
    expect(sel([...baseObjects(), v("staging/wal/wal_005/000000010000000000000006.zst", at(0), 9 * 1024 ** 3)])).toThrow(/bytes to fetch, more than/); // prettier-ignore
    expect(() => selectObjects(asMap(baseObjects()), "staging", "", "base_../x", target)).toThrow(/not a base backup name/); // prettier-ignore
  });

  it("[P0-15] passes the target to Postgres re-formatted from the parsed instant", () => {
    expect(pgTime(new Date("2026-11-16T09:30:24.344+01:00"))).toBe("2026-11-16 08:30:24.344+00");
  });

  it("[P0-15] reads where recovery stopped and names only the two known failures", () => {
    const log = "LOG:  recovery stopping before commit of transaction 755, time 2026-11-16 08:30:26.371245+00\nLOG:  selected new timeline ID: 2"; // prettier-ignore
    expect(stoppedAt(log)?.toISOString()).toBe("2026-11-16T08:30:26.371Z");
    expect(stoppedAt("LOG:  redo done")).toBeNull();
    expect(recoveryFailure("FATAL:  recovery ended before configured recovery target was reached", target)).toMatch(/^the archived WAL ends before 2026-11-16T08:30:24\.000Z/); // prettier-ignore
    expect(recoveryFailure("ERROR: duplicate key (email)=(a@b.c)", target)).toBe("the point-in-time recovery stopped with an error (server log withheld: it can quote data)"); // prettier-ignore
  });

  it("[P0-15] writes ustar headers tar accepts, and refuses names that could leave the directory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "moz-pitr-tar-"));
    try {
      const long = `production/wal/basebackups_005/${BASE}/tar_partitions/${"x".repeat(60)}.tar.zst`;
      const body = Buffer.from("hello");
      const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
      const tarball = Buffer.concat([
        tarHeader("staging/wal/wal_005/000000010000000000000005.zst", body.length, Date.now()),
        pad(body),
        tarHeader(long, 0, Date.now()),
        Buffer.alloc(1024),
      ]);
      writeFileSync(path.join(dir, "t.tar"), tarball);
      const listed = spawnSync("tar", ["-tf", "t.tar"], { cwd: dir, encoding: "utf8" });
      expect(listed.status, listed.stderr).toBe(0);
      expect(listed.stdout.trim().split("\n")).toEqual(["staging/wal/wal_005/000000010000000000000005.zst", long]); // prettier-ignore
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const bad of ["../x", "a/../../x", "a\\b", "/abs", "a b"]) {
      expect(() => tarHeader(bad, 1, 0), bad).toThrow(/tar name not allowed/);
    }
  });

  it("[P0-15] takes the exact bytes out of a literal packet (any header form, any chunking, CR/LF untouched)", async () => {
    const data = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x0d, 0x0a, 0x0d, ...Array.from({ length: 9000 }, (_, i) => i % 256)]); // prettier-ignore
    const lit = (body: Buffer) => Buffer.concat([Buffer.from([0x75, 3]), Buffer.from("abc"), Buffer.alloc(4), body]); // prettier-ignore
    const body = lit(data);
    const run = async (packet: Buffer, chunk: number) => {
      const out: Buffer[] = [];
      const parser = new LiteralBody();
      parser.on("data", (b: Buffer) => out.push(b));
      const done = new Promise<void>((resolve, reject) => {
        parser.on("end", resolve);
        parser.on("error", reject);
      });
      for (let i = 0; i < packet.length; i += chunk) parser.write(packet.subarray(i, i + chunk));
      parser.end();
      await done;
      return Buffer.concat(out);
    };
    const five = Buffer.concat([Buffer.from([0xcb, 0xff]), Buffer.alloc(4), body]);
    five.writeUInt32BE(body.length, 2);
    // Partial lengths: 4096 + 4096 + the rest as a two-octet length (as wal-g/Go writes them).
    const rest = body.length - 8192;
    const partial = Buffer.concat([
      Buffer.from([0xcb, 0xec]), body.subarray(0, 4096), Buffer.from([0xec]), body.subarray(4096, 8192),
      Buffer.from([((rest - 192) >> 8) + 192, (rest - 192) & 0xff]), body.subarray(8192),
    ]); // prettier-ignore
    const small = lit(Buffer.from("hi\r\n"));
    const oldFixed = Buffer.concat([Buffer.from([0xad, 0, 0]), body]); // old format, two-octet length
    oldFixed.writeUInt16BE(body.length, 1);
    const oldOpen = Buffer.concat([Buffer.from([0xaf]), body]); // old format, indeterminate
    for (const chunk of [1, 7, 4096, 1 << 20]) {
      expect(await run(five, chunk)).toEqual(data);
      expect(await run(partial, chunk)).toEqual(data);
      expect(await run(oldFixed, chunk)).toEqual(data);
      expect(await run(oldOpen, chunk)).toEqual(data);
      expect(await run(Buffer.concat([Buffer.from([0xcb, small.length]), small]), chunk)).toEqual(Buffer.from("hi\r\n")); // prettier-ignore
    }
    await expect(run(Buffer.from([0xc8, 3, 1, 2, 3]), 4)).rejects.toThrow("OpenPGP packet 8 is not literal data"); // prettier-ignore
    await expect(run(Buffer.concat([five, Buffer.from([0])]), 64)).rejects.toThrow("data after the OpenPGP literal packet"); // prettier-ignore
    await expect(run(five.subarray(0, five.length - 1), 64)).rejects.toThrow("truncated OpenPGP literal packet"); // prettier-ignore
    await expect(run(Buffer.from("28b52ffd", "hex"), 4)).rejects.toThrow("not an OpenPGP packet");
    await expect(run(Buffer.from([0xcb, 7, 0x78, 0, 0, 0, 0, 0, 1]), 4)).rejects.toThrow("unknown literal data format"); // prettier-ignore
  });

  it("[P0-15] --wal needs --target-time with a zone, not in the future; --target-time needs --wal", () => {
    const now = new Date("2026-11-16T12:00:00Z");
    const base = ["--key-file", "k.asc"];
    expect(parseArgs([...base, "--wal", "--target-time", "2026-11-16T08:30:00Z"], now).target).toEqual(new Date("2026-11-16T08:30:00Z")); // prettier-ignore
    expect(parseArgs(base, now).target).toBeUndefined();
    expect(() => parseArgs([...base, "--wal"], now)).toThrow("--target-time <ISO time with zone> is required"); // prettier-ignore
    expect(() => parseArgs([...base, "--wal", "--target-time", "2026-11-16T08:30:00"], now)).toThrow(/not an ISO time with a zone/); // prettier-ignore
    expect(() => parseArgs([...base, "--wal", "--target-time", "2026-11-17T08:30:00Z"], now)).toThrow(/in the future/); // prettier-ignore
    expect(() => parseArgs([...base, "--target-time", "2026-11-16T08:30:00Z"], now)).toThrow("--target-time needs --wal"); // prettier-ignore
    expect(() => parseArgs([...base, "--wal", "--target-time", "2026-11-16T08:30:00Z", "--max-age-hours", "5"], now)).toThrow(/not --wal/); // prettier-ignore
  });
});

describe("[P5-12] backup:verify --wal lists R2 without versions (H-102)", () => {
  /** A stand-in S3 client: answers each command type from canned pages and records what was asked. */
  const fake = (pages: Record<string, unknown[]>) => {
    const asked: { name: string; input: unknown }[] = [];
    return {
      asked,
      client: {
        send: (cmd: { constructor: { name: string }; input: unknown }) => {
          asked.push({ name: cmd.constructor.name, input: cmd.input });
          const next = pages[cmd.constructor.name]?.shift();
          if (!next) throw new Error(`${cmd.constructor.name} is not implemented`);
          return Promise.resolve(next);
        },
      } as unknown as Parameters<typeof listWalObjects>[0],
    };
  };
  const when = new Date("2026-12-17T01:00:00Z");

  it("[P5-12] R2: ListObjectsV2 pages (never ListObjectVersions), one entry per object, no version id", async () => {
    const { asked, client } = fake({
      ListObjectsV2Command: [
        {
          Contents: [{ Key: "staging/wal/wal_005/a.zst", Size: 10, LastModified: when }],
          IsTruncated: true,
          NextContinuationToken: "t1",
        },
        {
          Contents: [{ Key: "staging/wal/wal_005/b.zst", Size: 20, LastModified: when }],
          IsTruncated: false,
        },
      ],
    });
    const got = await listWalObjects(client, "moz-backups-staging", "staging/wal/", false, when);
    expect(got).toEqual([
      { key: "staging/wal/wal_005/a.zst", size: 10, lastModified: when },
      { key: "staging/wal/wal_005/b.zst", size: 20, lastModified: when },
    ]);
    expect(asked.map((a) => a.name)).toEqual([
      ListObjectsV2Command.name,
      ListObjectsV2Command.name,
    ]);
    expect(asked[1]?.input).toMatchObject({
      Bucket: "moz-backups-staging",
      ContinuationToken: "t1",
    });
  });

  it("[P5-12] B2: still every version (the oldest of each key is used)", async () => {
    const { asked, client } = fake({
      ListObjectVersionsCommand: [
        {
          Versions: [
            { Key: "staging/wal/wal_005/a.zst", VersionId: "v1", Size: 10, LastModified: when },
          ],
          IsTruncated: false,
        },
      ],
    });
    const got = await listWalObjects(client, "b", "staging/wal/", true, when);
    expect(got).toEqual([
      { key: "staging/wal/wal_005/a.zst", versionId: "v1", size: 10, lastModified: when },
    ]);
    expect(asked.map((a) => a.name)).toEqual([ListObjectVersionsCommand.name]);
  });

  /** A bucket of `pages` pages of 1,000 junk keys uploaded at `uploaded`, then one page with the genuine object. */
  const flooded = (pages: number, uploaded: Date | undefined) => {
    let asked = 0;
    const junk = Array.from({ length: 1_000 }, (_, i) => ({ Key: `staging/wal/0junk${String(i)}`, VersionId: "v", Size: 1, LastModified: uploaded })); // prettier-ignore
    const genuine = [{ Key: "staging/wal/wal_005/a.zst", VersionId: "v1", Size: 10, LastModified: when }]; // prettier-ignore
    const client = {
      send: () => {
        const more = asked++ < pages;
        const list = more ? junk : genuine;
        return Promise.resolve({ Contents: list, Versions: list, IsTruncated: more, NextContinuationToken: "t", NextKeyMarker: "k" }); // prettier-ignore
      },
    } as unknown as Parameters<typeof listWalObjects>[0];
    return { client, asked: () => asked };
  };
  const later = new Date(when.getTime() + 1);

  it.each([false, true])(
    "[P5-12] a flood of keys uploaded after the time limit is dropped page by page (versions: %s)",
    async (versioned) => {
      const { client, asked } = flooded(MAX_LISTED / 1_000 + 1, later);
      const got = await listWalObjects(client, "b", "staging/wal/", versioned, when);
      expect(got.map((o) => o.key)).toEqual(["staging/wal/wal_005/a.zst"]);
      expect(asked()).toBe(MAX_LISTED / 1_000 + 2);
    },
  );

  it.each([false, true])(
    "[P5-12] what is kept and how long the listing runs both have a limit (versions: %s)",
    async (versioned) => {
      const kept = flooded(MAX_PAGES, when);
      await expect(listWalObjects(kept.client, "b", "staging/wal/", versioned, when)).rejects.toThrow(/^more than 200000 objects under staging\/wal\/ from before .* \(RUNBOOK §6/); // prettier-ignore
      expect(kept.asked()).toBe(MAX_LISTED / 1_000 + 1);
      const long = flooded(MAX_PAGES + 10, later);
      await expect(listWalObjects(long.client, "b", "staging/wal/", versioned, when)).rejects.toThrow(/^more than 2000 pages of objects under staging\/wal\/ \(RUNBOOK §6/); // prettier-ignore
      expect(long.asked()).toBe(MAX_PAGES);
      // An object without an upload time is kept: what needs it fails by name instead of missing it.
      const untimed = await listWalObjects(flooded(1, undefined).client, "b", "staging/wal/", versioned, when); // prettier-ignore
      expect(untimed).toHaveLength(1_001);
    },
  );
});

describe("[P0-15] room for a long replay (KI-400)", () => {
  const MIB = 1024 * 1024;

  it("[P0-15] the scratch data directory has 4 GB for WAL beside the cluster", () => {
    const s = scratchSizes(70 * MIB, 100 * MIB);
    // Restored segments pile up to about 1 GB between two restartpoints, however small the cluster is.
    expect(s.data).toBe(120 * MIB + 4096 * MIB);
    expect(s.memory).toBeGreaterThan(s.restore + s.data);
  });

  it("[P0-15] the scratch container reaps wal-g's orphaned prefetch processes", () => {
    // Without an init they stay as zombies, one per WAL file, until --pids-limit stops the replay at ~250 files.
    expect(SCRATCH_LIMITS).toContain("--init");
    expect(SCRATCH_LIMITS).toContain("--pids-limit");
  });

  it("[P0-15] a process limit is named, also when Postgres then says the WAL ended", () => {
    const line = recoveryFailure(
      "runtime/cgo: pthread_create failed: Resource temporarily unavailable\nFATAL:  recovery ended before configured recovery target was reached\n",
      new Date("2026-12-28T22:30:00Z"),
    );
    expect(line).toContain("ran out of processes");
  });

  it("[P0-15] a full scratch disk is named, not reported as a broken backup", () => {
    const line = recoveryFailure(
      'FATAL:  could not write to file "pg_wal/x": No space left on device\n',
      new Date("2026-12-28T22:30:00Z"),
    );
    expect(line).toContain("ran out of room");
    expect(line).not.toContain("pg_wal/x");
  });
});
