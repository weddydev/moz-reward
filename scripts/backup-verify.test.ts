import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  databasesFor,
  dumpTimeProblem,
  failureReason,
  isOpenPgp,
  newestDumps,
  readBackupConstants,
  restoreEnv,
  restoreSource,
} from "./backup-verify";
import { findBash } from "./lib/find-bash";

const script = readFileSync(
  path.resolve(import.meta.dirname, "..", "infra", "host", "moz-backup"),
  "utf8",
);

describe("[P0-15] backup:verify pure parts", () => {
  const R2_URL = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";

  it("[P0-15] B2 (T-1): bucket, region, endpoint and the pinned fingerprint from infra/host/moz-backup", () => {
    expect(readBackupConstants(script, "staging")).toEqual({
      endpoint: "https://s3.eu-central-003.backblazeb2.com",
      region: "eu-central-003",
      bucket: "mozrewards-backups-dfd829",
      fingerprint: "1D1D1BF1F6FDA0F2EDA8FAA0D356B5CAA21C0F58",
      versioned: true,
    });
  });

  it.each(["staging", "production"] as const)(
    "[P5-12] R2 (%s): the endpoint given, region auto, the environment's bucket, no versions",
    (env) => {
      expect(readBackupConstants(script, env, R2_URL)).toEqual({
        endpoint: R2_URL,
        region: "auto",
        bucket: `moz-backups-${env}`,
        fingerprint: "1D1D1BF1F6FDA0F2EDA8FAA0D356B5CAA21C0F58",
        versioned: false,
      });
    },
  );

  it.each([
    "https://evil.example",
    "http://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    `${R2_URL}.evil.example`,
    `${R2_URL}/other-bucket`,
    "https://abc.r2.cloudflarestorage.com",
  ])("[P5-12] R2: refuses the endpoint %s", (endpoint) => {
    expect(() => readBackupConstants(script, "staging", endpoint)).toThrow(
      "R2_RESTORE_ENDPOINT is not an R2 S3 endpoint",
    );
  });

  it.each([
    ["B2_ENDPOINT=http://evil.example", "B2_ENDPOINT", undefined],
    ["PUBKEY_FPR=1D1D", "PUBKEY_FPR", undefined],
    ["", "B2_ENDPOINT", undefined],
    ["R2_BUCKET_PREFIX=Bad_Name", "R2_BUCKET_PREFIX", R2_URL],
    ["", "R2_ENDPOINT_RE", R2_URL],
  ])("[P0-15] refuses a missing or malformed constant: %s", (bad, name, endpoint) => {
    const text = script
      .split("\n")
      .map((l) => (l.startsWith(`${name}=`) ? bad : l))
      .join("\n");
    expect(() => readBackupConstants(text, "staging", endpoint)).toThrow(name);
  });

  const R2_VARS = {
    R2_RESTORE_ENDPOINT: R2_URL,
    R2_RESTORE_ACCESS_KEY_ID: "id-r2",
    R2_RESTORE_SECRET_ACCESS_KEY: "secret-r2",
  };

  it("[P5-12] the restore reads R2 with the R2 restore token when it is exported (even with B2's too)", () => {
    const src = restoreSource(script, "production", {
      ...R2_VARS,
      B2_RESTORE_KEY_ID: "id-b2",
      B2_RESTORE_KEY: "secret-b2",
    });
    expect(src.constants.bucket).toBe("moz-backups-production");
    expect(src.constants.versioned).toBe(false);
    expect(src.credentials).toEqual({ accessKeyId: "id-r2", secretAccessKey: "secret-r2" });
  });

  it("[P5-12] until H-102 step 5, B2's read-only key alone still reads B2", () => {
    const src = restoreSource(script, "staging", { B2_RESTORE_KEY_ID: "i", B2_RESTORE_KEY: "s" });
    expect(src.constants.bucket).toBe("mozrewards-backups-dfd829");
    expect(src.constants.versioned).toBe(true);
  });

  it.each([
    [{}, "export R2_RESTORE_ENDPOINT, R2_RESTORE_ACCESS_KEY_ID, R2_RESTORE_SECRET_ACCESS_KEY"],
    [{ ...R2_VARS, R2_RESTORE_SECRET_ACCESS_KEY: "" }, "export R2_RESTORE_SECRET_ACCESS_KEY too"],
    [{ ...R2_VARS, R2_RESTORE_ENDPOINT: "https://evil.example" }, "not an R2 S3 endpoint"],
  ])("[P5-12] refuses an incomplete or wrong restore source %#", (vars, message) => {
    let thrown = "";
    try {
      restoreSource(script, "staging", vars);
    } catch (e) {
      thrown = (e as Error).message;
    }
    expect(thrown).toContain(message);
    expect(thrown).not.toContain("secret-r2");
  });

  it("[P0-15] staging restores moz; production also umami (as moz-backup's databases)", () => {
    expect(databasesFor("staging")).toEqual(["moz"]);
    expect(databasesFor("production")).toEqual(["moz", "umami"]);
  });

  it("[P0-15] picks the newest dump per database and ignores other environments and stray keys", () => {
    const newest = newestDumps(
      [
        "staging/dumps/2026-11-14/moz-20261114T023001Z.dump.gpg",
        "staging/dumps/2026-11-15/moz-20261115T023005Z.dump.gpg",
        "staging/dumps/2026-11-15/moz-20261115T010000Z.dump.gpg",
        "production/dumps/2026-11-16/moz-20261116T023000Z.dump.gpg",
        "staging/dumps/2026-11-16/moz-20261116T023000Z.dump",
        "staging/dumps/2026-11-16/moz-20261399T023000Z.dump.gpg",
        "staging/wal/basebackups_005/x",
      ].map((key) => ({ key, lastModified: new Date("2026-11-15T02:31:00Z") })),
      "staging",
    );
    expect([...newest.keys()]).toEqual(["moz"]);
    expect(newest.get("moz")?.key).toBe("staging/dumps/2026-11-15/moz-20261115T023005Z.dump.gpg");
    expect(newest.get("moz")?.takenAt.toISOString()).toBe("2026-11-15T02:30:05.000Z");
  });

  it("[P5-12] ignores moz-backup's bucket lock canaries under <env>/dumps/ (security review 17 Dec)", () => {
    const canaries = [
      "staging/dumps/.lock-canary-2026-12-18",
      "staging/dumps/.lock-canary-2026-12-17",
    ].map((key) => ({ key, lastModified: new Date("2026-12-18T02:31:00Z") }));
    expect(newestDumps(canaries, "staging").size).toBe(0);
    const dump = {
      key: "staging/dumps/2026-12-17/moz-20261217T023001Z.dump.gpg",
      lastModified: new Date("2026-12-17T02:31:00Z"),
    };
    const newest = newestDumps([...canaries, dump], "staging");
    expect([...newest.keys()]).toEqual(["moz"]);
    expect(newest.get("moz")?.key).toBe(dump.key);
  });

  it("[P0-15] recognises an OpenPGP message by its first packet, not a plain pg_dump archive", () => {
    for (const b of [0x84, 0x85, 0x86, 0x87, 0xc1]) expect(isOpenPgp(b)).toBe(true);
    for (const b of ["P".charCodeAt(0), 0x00, 0x83, 0xc2, undefined])
      expect(isOpenPgp(b)).toBe(false);
  });

  const dump = (name: string, uploaded?: string) => ({
    db: "moz",
    key: `staging/dumps/x/moz-${name}.dump.gpg`,
    takenAt: new Date(name),
    uploadedAt: uploaded ? new Date(uploaded) : undefined,
  });
  const NOW = new Date("2026-11-15T12:00:00Z");

  it("[P0-15] measures the age from the server's upload time and accepts a fresh dump", () => {
    expect(
      dumpTimeProblem(dump("2026-11-15T02:30:00Z", "2026-11-15T02:34:00Z"), NOW, 26),
    ).toBeNull();
    expect(dumpTimeProblem(dump("2026-11-14T08:00:00Z", "2026-11-14T08:05:00Z"), NOW, 26)).toMatch(
      /is 27\.9 h old, more than 26 h$/,
    );
  });

  it("[P0-15] refuses a dump named in the future (it would stay newest for ever) or far from its upload time", () => {
    expect(dumpTimeProblem(dump("2099-01-01T00:00:00Z", "2026-11-15T11:00:00Z"), NOW, 26)).toMatch(
      /named after a time in the future$/,
    );
    expect(dumpTimeProblem(dump("2026-11-15T11:00:00Z", "2026-11-15T09:30:00Z"), NOW, 26)).toMatch(
      /more than 1 h from the time in its name$/,
    );
    expect(dumpTimeProblem(dump("2026-11-15T11:00:00Z"), NOW, 26)).toMatch(/no upload time/);
    // Within the 10-minute clock slack.
    expect(
      dumpTimeProblem(dump("2026-11-15T12:05:00Z", "2026-11-15T12:05:30Z"), NOW, 26),
    ).toBeNull();
  });

  it("[P0-15] a failed restore reports only our own messages, never row values from Postgres", () => {
    const pg = [
      'pg_restore: error: COPY failed for table "users": ERROR:  duplicate key value violates unique constraint',
      "DETAIL:  Key (email)=(jane@example.com) already exists.",
      'CONTEXT:  COPY users, line 3, column phone: "+447700900123"',
    ].join("\n");
    const failed = `${pg}\nmoz-backup: pg_restore of moz failed (exit 1)\n`;
    expect(failureReason(failed, 1)).toBe("pg_restore of moz failed (exit 1)");
    expect(failureReason(pg, 1)).toBe("the restore failed (exit 1)");
    expect(
      failureReason(
        "psql:<stdin>:40: ERROR:  backup check failed: rls (missing on shops)\nCONTEXT: PL/pgSQL",
        3,
      ),
    ).toBe("backup check failed: rls (missing on shops)");
    for (const out of [failureReason(failed, 1), failureReason(pg, 1)]) {
      expect(out).not.toMatch(/jane|447700/);
    }
  });

  // Found on the first real run from Windows (16 Nov): Git for Windows' bash rewrote `PGDATA=/var/lib/…` and the
  // `--tmpfs /var/lib/…` targets into `C:/Program Files/Git/var/lib/…` before docker.exe saw them, so the scratch
  // Postgres exited at once ("mkdir: cannot create directory 'C:'"). A native program (node.exe here, docker.exe
  // in the restore) must get container paths exactly as written. On Linux and macOS this holds trivially.
  it("[P0-15] the restore shell passes container paths to native programs unchanged (Git Bash on Windows)", () => {
    const env = restoreEnv({ env: "staging", image: "img", repoRoot: "/repo" }, "/w", "/h", [
      "moz",
    ]);
    const out = spawnSync(
      findBash(),
      [
        "-c",
        String.raw`"$NODE_BIN" -e "process.stdout.write(process.argv.slice(1).join('|'))" /var/lib/postgresql/data PGDATA=/var/lib/postgresql/data/pgdata`,
      ],
      { encoding: "utf8", env: { ...env, NODE_BIN: process.execPath } },
    );
    expect(out.status).toBe(0);
    expect(out.stdout).toBe("/var/lib/postgresql/data|PGDATA=/var/lib/postgresql/data/pgdata");
  });
});
