import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { rlsState } from "./check-migrations";
import { findBash } from "./lib/find-bash";

/**
 * P0-15 D1: `infra/host/moz-backup` (root, run by systemd). These tests source it in bash and drive its pure
 * functions: argument validation, the OpenPGP check before upload, the S3 listing parsers and the check that
 * what B2 stored is what was sent. The end-to-end run against MinIO is tests/integration/backup-pipeline.test.ts.
 */
const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "infra", "host", "moz-backup").replaceAll("\\", "/");
const bash = findBash();
const tmp = mkdtempSync(path.join(tmpdir(), "moz-backup-unit-"));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type Run = { status: number | null; stdout: string; stderr: string };
function run(body: string, args: string[] = [], input = ""): Run {
  const result = spawnSync(bash, ["-c", `source "$1"; shift; ${body}`, "_", script, ...args], {
    input,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const KEY = "staging/dumps/2026-11-14/moz-20261114T023001Z.dump.gpg";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";

const listXml = (
  entries: { key: string; size: number; etag: string; uploaded?: string }[],
): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>b</Name><Prefix>${KEY}</Prefix>
<KeyCount>${String(entries.length)}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>
${entries
  .map(
    (e) =>
      `<Contents><Key>${e.key}</Key><LastModified>${e.uploaded ?? "2026-11-14"}T02:30:05.000Z</LastModified><ETag>&quot;${e.etag}&quot;</ETag><Size>${String(e.size)}</Size><StorageClass>STANDARD</StorageClass></Contents>`,
  )
  .join("\n")}
</ListBucketResult>`;

const versionsXml = (
  entries: { kind: "Version" | "DeleteMarker"; key: string; id: string }[],
): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>b</Name><Prefix>${KEY}</Prefix>
${entries
  .map(
    (e) =>
      `<${e.kind}><Key>${e.key}</Key><VersionId>${e.id}</VersionId><IsLatest>true</IsLatest><LastModified>2026-11-14T02:30:05.000Z</LastModified>${
        e.kind === "Version" ? `<ETag>"${MD5}"</ETag><Size>100</Size>` : ""
      }</${e.kind}>`,
  )
  .join("\n")}
</ListVersionsResult>`;

describe("[P0-15] moz-backup arguments", () => {
  it.each([
    ["run", "staging"],
    ["run", "production"],
    ["drill", "staging"],
    ["drill", "production"],
    ["base", "staging"],
    ["wal-on", "production"],
    ["wal-off", "staging"],
  ])("[P0-15] accepts %s %s", (cmd, env) => {
    const r = run('check_args "$@"; printf "%s\\n" "${REQ[@]}"', [cmd, env]);
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split("\n")).toEqual([cmd, env]);
  });

  it.each([
    [[]],
    [["run"]],
    [["run", "dev"]],
    [["dump", "staging"]],
    [["run", "staging", "extra"]],
    [["run", "Staging"]],
    [["wal", "staging"]],
    [["base-push", "staging"]],
  ])("[P0-15] refuses %j with exit 64", (args) => {
    const r = run('check_args "$@"', args);
    expect(r.status).toBe(64);
    expect(r.stderr).toMatch(/^moz-backup: refused: /);
  });

  it("[P0-15] backs up both databases in production and the app database on staging", () => {
    expect(run("databases production; databases staging").stdout).toBe("moz umami\nmoz\n");
  });
});

describe("[P0-15] moz-backup refuses to upload anything that is not an OpenPGP message", () => {
  const file = (name: string, bytes: number[]): string => {
    const p = path.join(tmp, name);
    writeFileSync(p, Buffer.from(bytes));
    return p.replaceAll("\\", "/");
  };

  it.each([
    ["old-format PKESK (0x85)", [0x85, 0x01, 0x0c]],
    ["old-format PKESK (0x84)", [0x84, 0x5e]],
    ["new-format PKESK (0xC1)", [0xc1, 0x5e, 0x03]],
  ])("[P0-15] accepts %s", (name, bytes) => {
    expect(run('is_openpgp "$1"', [file(name, bytes)]).status).toBe(0);
  });

  it.each([
    ["a pg_dump custom archive (PGDMP)", [...Buffer.from("PGDMP")]],
    ["plain SQL", [...Buffer.from("-- PostgreSQL database dump")]],
    ["an OpenPGP literal-data packet (unencrypted)", [0xcb, 0x10]],
    ["an empty file", []],
  ])("[P0-15] refuses %s", (name, bytes) => {
    expect(run('is_openpgp "$1"', [file(name, bytes)]).status).not.toBe(0);
  });
});

describe("[P0-15] moz-backup object keys and listings", () => {
  it("[P0-15] names dumps <env>/dumps/<date>/<db>-<stamp>.dump.gpg", () => {
    expect(run("object_key staging 2026-11-14 moz 20261114T023001Z").stdout.trim()).toBe(KEY);
  });

  it("[P0-15] percent-encodes the prefix and refuses unexpected characters", () => {
    expect(run('query_encode "$1"', [KEY]).stdout).toBe(KEY.replaceAll("/", "%2F"));
    expect(run('query_encode "$1"', ["a&b=c"]).status).not.toBe(0);
  });

  it("[P0-15] reads size and ETag of exactly the uploaded key (quotes removed)", () => {
    const xml = listXml([
      { key: `${KEY}.other`, size: 1, etag: "0".repeat(32) },
      { key: KEY, size: 123456, etag: MD5 },
    ]);
    const r = run('xml_object "$1"', [KEY], xml);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`123456 ${MD5}\n`);
  });

  it("[P0-15] reads the ETag whichever way the quotes are encoded (&#34; is MinIO's)", () => {
    for (const quote of ["&#34;", '"']) {
      const xml = listXml([{ key: KEY, size: 1, etag: MD5 }]).replaceAll("&quot;", quote);
      expect(run('xml_object "$1"', [KEY], xml).stdout).toBe(`1 ${MD5}\n`);
    }
  });

  it("[P0-15] fails when the key is not listed", () => {
    expect(run('xml_object "$1"', [KEY], listXml([])).status).not.toBe(0);
  });

  it("[P0-15] lists versions and delete markers of exactly that key", () => {
    const xml = versionsXml([
      { kind: "Version", key: KEY, id: "4_z27c88f1d_v1" },
      { kind: "DeleteMarker", key: KEY, id: "4_z27c88f1d_dm" },
      { kind: "Version", key: `${KEY}.x`, id: "other" },
    ]);
    const r = run('xml_versions "$1"', [KEY], xml);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("version 4_z27c88f1d_v1\ndelete-marker 4_z27c88f1d_dm\n");
  });
});

describe("[P0-15] moz-backup checks what was stored against what was sent", () => {
  const stored = (size: number, md5: string, version = "", versions = ""): Run =>
    run('check_stored "$1" "$2" "$3" "$4" "$5" "$6"', [
      KEY,
      String(size),
      md5,
      version,
      listXml([{ key: KEY, size: 100, etag: MD5 }]),
      versions,
    ]);

  it("[P0-15] passes when size and MD5 match (unversioned)", () => {
    expect(stored(100, MD5).status).toBe(0);
  });

  it("[P0-15] passes when the upload is the key's only version", () => {
    const versions = versionsXml([{ kind: "Version", key: KEY, id: "v1" }]);
    expect(stored(100, MD5, "v1", versions).status).toBe(0);
  });

  it.each([
    ["the size differs", 99, MD5, "", "", /stored size 100 differs/],
    ["the MD5 differs", 100, "f".repeat(32), "", "", /ETag differs/],
    [
      "another version exists (an overwrite)",
      100,
      MD5,
      "v2",
      versionsXml([
        { kind: "Version", key: KEY, id: "v2" },
        { kind: "Version", key: KEY, id: "v1" },
      ]),
      /other versions or delete markers: 2 entries/,
    ],
    [
      "a delete marker hides it",
      100,
      MD5,
      "v1",
      versionsXml([
        { kind: "DeleteMarker", key: KEY, id: "dm" },
        { kind: "Version", key: KEY, id: "v1" },
      ]),
      /other versions or delete markers/,
    ],
    [
      "the listed version is not the one uploaded",
      100,
      MD5,
      "v1",
      versionsXml([{ kind: "Version", key: KEY, id: "v0" }]),
      /other versions/,
    ],
  ])("[P0-15] fails when %s", (_name, size, md5, version, versions, message) => {
    const r = stored(size, md5, version, versions);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(message);
  });

  it("[P0-15] fails on a multipart upload (its ETag is not an MD5)", () => {
    const r = run('check_stored "$1" 100 "$2" "" "$3"', [
      KEY,
      MD5,
      listXml([{ key: KEY, size: 100, etag: `${MD5}-2` }]),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/multipart/);
  });
});

/** load_creds on a temporary backup.env, then `show` (default: the key pair's lengths). */
function creds(
  body: string,
  env = "staging",
  show = 'printf "%s|%s" "${#S3_KEY_ID}" "${#S3_SECRET}"',
): Run {
  const etc = path.join(tmp, `etc-${String(Math.random()).slice(2)}`);
  mkdirSync(path.join(etc, env, "env"), { recursive: true });
  writeFileSync(path.join(etc, env, "env", "backup.env"), body);
  return run(`MOZ_ETC_ROOT="$1"; load_creds "$2"; ${show}`, [etc.replaceAll("\\", "/"), env]);
}

describe("[P0-15] moz-backup credentials file", () => {
  it("[P0-15] reads the two keys moz-deploy wrote", () => {
    const r = creds(
      "# Written by moz-deploy write-env (staging/backup). Do not edit by hand.\nB2_KEY_ID='003a1b2c3d4e5f60000000009'\nB2_APP_KEY='K003abcdefghijklmnopqrstuvwxyzABCD'\n",
    );
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("25|34");
  });

  it.each([
    ["a missing secret", "B2_KEY_ID='003a1b2c3d4e5f60000000009'\n", /B2_APP_KEY missing/],
    ["an unquoted line", "B2_KEY_ID=003a1b2c3d4e5f60000000009\n", /unexpected line/],
    [
      "a malformed key id",
      "B2_KEY_ID='bad id'\nB2_APP_KEY='K003abcdefghijklmnopqrstuvwxyzABCD'\n",
      /B2_KEY_ID missing or malformed/,
    ],
  ])("[P0-15] refuses %s", (_name, body, message) => {
    const r = creds(body);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(message);
  });

  it("[P0-15] fails clearly when the file does not exist yet (before H-102)", () => {
    const r = run('MOZ_ETC_ROOT="$1"; load_creds staging', [tmp.replaceAll("\\", "/")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no backup credentials.*H-102/);
  });

  it("[P5-12] B2 key pair: the fixed B2 endpoint, region and bucket (T-1, until H-102 step 4)", () => {
    const r = creds(
      `B2_KEY_ID='003a1b2c3d4e5f60000000009'\nB2_APP_KEY='K003abcdefghijklmnopqrstuvwxyzABCD'\n`,
      "staging",
      'printf "%s|%s|%s|%s" "$S3_PROVIDER" "$S3_ENDPOINT" "$S3_REGION" "$S3_BUCKET"',
    );
    expect(r.stdout).toBe(
      "b2|https://s3.eu-central-003.backblazeb2.com|eu-central-003|mozrewards-backups-dfd829",
    );
  });
});

describe("[P5-12] moz-backup on R2 (H-102)", () => {
  const ACCOUNT = "0123456789abcdef0123456789abcdef";
  const R2_ID = "a".repeat(32);
  const R2_SECRET = "b".repeat(64);
  const r2Body = (
    endpoint = `https://${ACCOUNT}.r2.cloudflarestorage.com`,
    id = R2_ID,
    secret = R2_SECRET,
  ) =>
    `# Written by moz-deploy write-env (staging/backup). Do not edit by hand.\nR2_ENDPOINT='${endpoint}'\nR2_ACCESS_KEY_ID='${id}'\nR2_SECRET_ACCESS_KEY='${secret}'\n`;
  const show =
    'printf "%s|%s|%s|%s|%s|%s" "$S3_PROVIDER" "$S3_ENDPOINT" "$S3_REGION" "$S3_BUCKET" "${#S3_KEY_ID}" "${#S3_SECRET}"';

  it.each(["staging", "production"])(
    "[P5-12] %s: endpoint from the file, region auto, the environment's own bucket",
    (env) => {
      const r = creds(r2Body(), env, show);
      expect(r.stderr).toBe("");
      expect(r.stdout).toBe(
        `r2|https://${ACCOUNT}.r2.cloudflarestorage.com|auto|moz-backups-${env}|32|64`,
      );
    },
  );

  it("[P5-12] accepts the EU jurisdiction endpoint", () => {
    const r = creds(r2Body(`https://${ACCOUNT}.eu.r2.cloudflarestorage.com`), "staging", show);
    expect(r.status).toBe(0);
  });

  it.each([
    [
      "another host",
      r2Body("https://evil.example"),
      /R2_ENDPOINT missing or not an R2 S3 endpoint/,
    ],
    ["plain http", r2Body(`http://${ACCOUNT}.r2.cloudflarestorage.com`), /not an R2 S3 endpoint/],
    [
      "a look-alike host",
      r2Body(`https://${ACCOUNT}.r2.cloudflarestorage.com.evil.example`),
      /not an R2 S3 endpoint/,
    ],
    [
      "a path after the host",
      r2Body(`https://${ACCOUNT}.r2.cloudflarestorage.com/other-bucket`),
      /not an R2 S3 endpoint/,
    ],
    ["a short account id", r2Body("https://abc.r2.cloudflarestorage.com"), /not an R2 S3 endpoint/],
    ["a malformed key id", r2Body(undefined, "not-hex"), /R2_ACCESS_KEY_ID missing or malformed/],
    [
      "a malformed secret",
      r2Body(undefined, R2_ID, "short"),
      /R2_SECRET_ACCESS_KEY missing or malformed/,
    ],
    ["a missing secret", r2Body().replace(/^R2_SECRET.*$/m, ""), /R2_SECRET_ACCESS_KEY missing/],
    [
      "R2 and B2 keys together",
      `${r2Body()}B2_KEY_ID='003a1b2c3d4e5f60000000009'\n`,
      /both R2 and B2 keys/,
    ],
  ])("[P5-12] refuses %s", (_name, body, message) => {
    const r = creds(body, "staging", show);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(message);
    expect(r.stdout).toBe("");
  });

  // put_object with curl replaced by a stub that prints its headers and answers with a version id.
  const put = (provider: "r2" | "b2"): Run => {
    const work = mkdtempSync(path.join(tmp, "put-")).replaceAll("\\", "/");
    const file = path.join(work, "x.gpg").replaceAll("\\", "/");
    writeFileSync(file, "x");
    return run(
      `WORK="$1"; S3_PROVIDER=${provider}; S3_ENDPOINT=https://e.example; S3_BUCKET=b
       s3() { local a h=""; for a in "$@"; do [[ $a == -D ]] && h=1 && continue; if [[ $h == 1 ]]; then printf 'HTTP/1.1 200 OK\r\nx-amz-version-id: v123\r\n' >"$a"; h=""; fi; done; printf '%s\n' "$@" >"$WORK/args"; }
       v=$(put_object "$2" k/x.gpg md5b64 sha) || exit 1; printf 'version=%s\n' "$v"; cat "$WORK/args"`,
      [work, file],
    );
  };

  it("[P5-12] R2: the upload is write-once (If-None-Match: *) and no version id is returned", () => {
    const r = put("r2");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^version=\n/);
    expect(r.stdout).toContain("\nIf-None-Match: *\n");
    expect(r.stdout).toContain("\nContent-MD5: md5b64\n");
  });

  it("[P5-12] B2: no If-None-Match, and the version id is checked as before", () => {
    const r = put("b2");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^version=v123\n/);
    expect(r.stdout).not.toContain("If-None-Match");
  });

  // check_bucket_lock with curl stubbed: listing (canary listed or not), PUT and DELETE are logged to stdout and the
  // DELETE answers with the given HTTP status (`oldCode` for the canary of 29 days ago, 18 Nov). `older`: the dates of
  // the other canaries in the folder; `oldDumps`: dumps of 18 Nov are there.
  const lockCheck = (
    deleteCode: string,
    opts: {
      provider?: "r2" | "b2";
      listed?: boolean;
      folder?: "dumps" | "wal";
      older?: string[];
      oldCode?: string;
      oldDumps?: boolean;
      /** The canary dates the host has on record (the file's lines). */
      record?: string[];
      /** Canaries only a lookup by their own key finds (the listing stops at 1,000 keys). */
      unlisted?: string[];
      /** The day a canary was uploaded, when it isn't the one in its name. */
      uploaded?: Record<string, string>;
      /** S3 answers no upload. */
      putFails?: boolean;
    } = {},
  ): Run & { record: string[] | null } => {
    const work = mkdtempSync(path.join(tmp, "lock-")).replaceAll("\\", "/");
    const folder = opts.folder ?? "dumps";
    const record = path.join(work, "staging", `lock-canaries-${folder}`);
    mkdirSync(path.dirname(record));
    if (opts.record !== undefined) writeFileSync(record, opts.record.join("\n"));
    const canary = `staging/${folder}/.lock-canary-2026-12-17`;
    const xml = (keys: string[]): string =>
      listXml(
        keys.map((key) => {
          const day = /\.lock-canary-(.*)$/.exec(key)?.[1] ?? "2026-11-14";
          return { key, size: 66, etag: MD5, uploaded: opts.uploaded?.[day] ?? day };
        }),
      );
    const listing = xml([
      ...(opts.unlisted ?? []).map((d) => `staging/${folder}/.lock-canary-${d}`),
      ...(opts.listed ? [canary] : []),
    ]);
    const all = xml([
      ...(opts.older ?? []).map((d) => `staging/${folder}/.lock-canary-${d}`),
      ...(opts.putFails && !opts.listed ? [] : [canary]),
    ]);
    const dumps = xml(opts.oldDumps ? ["staging/dumps/2026-11-18/moz-1.dump.gpg"] : []);
    const r = run(
      `WORK="$1" MOZ_DATA_ROOT="$1"; S3_PROVIDER=${opts.provider ?? "r2"}; S3_ENDPOINT=https://e.example; S3_BUCKET=b
       LISTING=$2 CODE=$3 ALL=$5 DUMPS=$6 OLDCODE=$7
       s3() {
         local a prev="" method=GET url=""
         for a in "$@"; do
           [[ $prev == -X ]] && method=$a
           [[ $prev == -T ]] && method=PUT
           [[ $a == https://* ]] && url=$a
           prev=$a
         done
         echo "$method \${url#https://e.example/}" >>"$WORK/log"
         case $method in
           GET)
             case $url in
               *.lock-canary-) printf '%s' "$ALL" ;;
               *2026-11-18%2F) printf '%s' "$DUMPS" ;;
               *) printf '%s' "$LISTING" ;;
             esac ;;
           DELETE)
             [[ $url != *2026-11-18 ]] || CODE=$OLDCODE
             printf '%s' "$CODE"; [[ $CODE == 2* ]] ;;
           PUT) ${opts.putFails ? "return 1" : ":"} ;;
         esac
       }
       rc=0; (check_bucket_lock staging "$4" 2026-12-17) || rc=$?; cat "$WORK/log" 2>/dev/null || true; exit "$rc"`,
      [work, listing, deleteCode, folder, all, dumps, opts.oldCode ?? "409"],
    );
    return { ...r, record: existsSync(record) ? readFileSync(record, "utf8").trim().split("\n") : null }; // prettier-ignore
  };

  it("[P5-12] R2 bucket lock: uploads a missing canary, a refused delete (403/409/412) passes", () => {
    for (const code of ["403", "409", "412"]) {
      const r = lockCheck(code);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(
        [
          "GET b?list-type=2&prefix=staging%2Fdumps%2F.lock-canary-2026-12-17",
          "PUT b/staging/dumps/.lock-canary-2026-12-17",
          "DELETE b/staging/dumps/.lock-canary-2026-12-17",
          "GET b?list-type=2&prefix=staging%2Fdumps%2F.lock-canary-",
          "",
        ].join("\n"),
      );
      expect(r.stderr).toContain(`bucket lock on staging/dumps/ holds`);
    }
  });

  it("[P5-12] R2 bucket lock: an existing canary is not uploaded again", () => {
    const r = lockCheck("403", { listed: true });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("PUT ");
    expect(r.stdout).toContain("DELETE b/staging/dumps/.lock-canary-2026-12-17");
  });

  it("[P5-12] R2 bucket lock: a delete that succeeds fails the run and puts the canary back", () => {
    for (const code of ["204", "200"]) {
      const r = lockCheck(code, { listed: true });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("bucket lock missing on staging/dumps/");
      expect(r.stdout.trim().split("\n")).toEqual([
        "GET b?list-type=2&prefix=staging%2Fdumps%2F.lock-canary-2026-12-17",
        "DELETE b/staging/dumps/.lock-canary-2026-12-17",
        "PUT b/staging/dumps/.lock-canary-2026-12-17",
        // The record is still checked; the canary of 29 days ago is left alone.
        "GET b?list-type=2&prefix=staging%2Fdumps%2F.lock-canary-",
      ]);
    }
  });

  it("[P5-12] R2 bucket lock: one problem doesn't hide the next: a missing canary, a rule cut short, no upload today", () => {
    const record = ["2026-11-18", "2026-12-01", "2026-12-16"];
    const older = ["2026-11-18", "2026-12-16"];
    const cut = lockCheck("409", { listed: true, older, record, oldCode: "204" });
    expect(cut.status).toBe(1);
    expect(cut.stderr).toContain("gone from staging/dumps/: 2026-12-01;");
    expect(cut.stderr).toContain("bucket lock missing on staging/dumps/: deleting staging/dumps/.lock-canary-2026-11-18 succeeded"); // prettier-ignore
    const noUpload = lockCheck("409", { putFails: true, older, record });
    expect(noUpload.status).toBe(1);
    expect(noUpload.stderr).toContain("could not upload the bucket lock canary");
    expect(noUpload.stderr).toContain("gone from staging/dumps/: 2026-12-01;");
    // Never uploaded, so its delete would answer 204: that is no missing lock.
    expect(noUpload.stdout).not.toContain("DELETE b/staging/dumps/.lock-canary-2026-12-17");
    // The lock is off and a canary is gone: one message each, and the old canary isn't deleted for nothing.
    const off = lockCheck("204", { listed: true, older, record });
    expect(off.status).toBe(1);
    expect(off.stderr).toContain("gone from staging/dumps/: 2026-12-01;");
    expect(off.stderr.match(/bucket lock missing/g)).toHaveLength(1);
    expect(off.stdout).not.toContain("DELETE b/staging/dumps/.lock-canary-2026-11-18");
  });

  it("[P5-12] R2 bucket lock: a canary the listing leaves out is looked up by its own key before it counts as gone", () => {
    const record = ["2026-11-18", "2026-12-01", "2026-12-16"];
    const r = lockCheck("409", { listed: true, older: ["2026-12-16"], unlisted: ["2026-11-18", "2026-12-01"], record }); // prettier-ignore
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("deleting staging/dumps/.lock-canary-2026-11-18 was refused");
  });

  it("[P5-12] R2 bucket lock: a canary deleted and uploaded again on a later day counts as gone", () => {
    const record = ["2026-11-18", "2026-12-01", "2026-12-16"];
    const opts = { listed: true, older: record, record };
    const again = lockCheck("409", { ...opts, uploaded: { "2026-12-01": "2026-12-10" } });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain(
      "gone from staging/dumps/: 2026-12-01 (uploaded on 2026-12-10);",
    );
    // Taken off the record once settled: the bucket's copy doesn't put it back.
    const settled = lockCheck("409", { ...opts, record: ["2026-11-18", "2026-12-16"], uploaded: { "2026-12-01": "2026-12-10" } }); // prettier-ignore
    expect(settled.status, settled.stderr).toBe(0);
    expect(settled.record).toEqual(["2026-11-18", "2026-12-16", "2026-12-17"]);
    // A run that went past midnight UTC uploaded it the day after; across a month's end too.
    const late = lockCheck("409", { listed: true, older: [...record, "2026-11-30"].sort(), record: [...record, "2026-11-30"].sort(), uploaded: { "2026-11-30": "2026-12-01", "2026-12-16": "2026-12-17" } }); // prettier-ignore
    expect(late.status, late.stderr).toBe(0);
    // This script puts the canary of 29 days ago back when its delete went through: a run repeated after the rule is
    // restored passes.
    const putBack = lockCheck("409", { ...opts, uploaded: { "2026-11-18": "2026-12-17" } });
    expect(putBack.status, putBack.stderr).toBe(0);
    expect(putBack.stderr).toContain("deleting staging/dumps/.lock-canary-2026-11-18 was refused");
  });

  it("[P5-12] R2 bucket lock: a canary planted ahead of its day fails that night, and never stands in for a real one", () => {
    const planted = lockCheck("409", { listed: true, uploaded: { "2026-12-17": "2026-12-02" } });
    expect(planted.status).toBe(1);
    expect(planted.stderr).toContain("staging/dumps/.lock-canary-2026-12-17 was already there, uploaded on 2026-12-02"); // prettier-ignore
    expect(planted.record).not.toContain("2026-12-17");
    // 29 days later it is older than the lock: its delete could go through though the rule is fine, so it isn't tried.
    const old = lockCheck("409", { listed: true, older: ["2026-11-15", "2026-11-18"], uploaded: { "2026-11-18": "2026-11-10" }, oldCode: "204" }); // prettier-ignore
    expect(old.stdout).not.toContain("DELETE b/staging/dumps/.lock-canary-2026-11-18");
    expect(old.stderr).not.toContain("bucket lock missing");
  });

  it("[P5-12] R2 bucket lock: any other answer (no answer, 404, 500) fails: the lock can't be confirmed", () => {
    for (const code of ["000", "404", "500", "garbage"]) {
      const r = lockCheck(code, { listed: true });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(
        /could not check the bucket lock on staging\/dumps\/: .* HTTP (000|404|500)/,
      );
    }
  });

  it("[P5-12] R2 bucket lock on <env>/wal/ (C-232): its own canary there, a refused delete passes", () => {
    const r = lockCheck("409", { folder: "wal" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(
      [
        "GET b?list-type=2&prefix=staging%2Fwal%2F.lock-canary-2026-12-17",
        "PUT b/staging/wal/.lock-canary-2026-12-17",
        "DELETE b/staging/wal/.lock-canary-2026-12-17",
        "GET b?list-type=2&prefix=staging%2Fwal%2F.lock-canary-",
        "",
      ].join("\n"),
    );
    expect(r.stderr).toContain("bucket lock on staging/wal/ holds");
  });

  it("[P5-12] R2 bucket lock on <env>/wal/ (C-232): a delete that succeeds fails and puts the canary back", () => {
    const r = lockCheck("204", { folder: "wal", listed: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("bucket lock missing on staging/wal/");
    expect(r.stdout).toContain("PUT b/staging/wal/.lock-canary-2026-12-17");
  });

  it(
    "[P5-12] R2 bucket lock: the canary of 29 days ago must be refused too (a rule cut to a few days)",
    { timeout: 30_000 },
    () => {
      for (const folder of ["dumps", "wal"] as const) {
        const old = `staging/${folder}/.lock-canary-2026-11-18`;
        const older = ["2026-11-14", "2026-11-18", "2026-12-16"];
        const ok = lockCheck("409", { listed: true, folder, older });
        expect(ok.status, ok.stderr).toBe(0);
        expect(ok.stderr).toContain(`deleting ${old} was refused, HTTP 409`);
        const cut = lockCheck("409", { listed: true, folder, older, oldCode: "204" });
        expect(cut.status).toBe(1);
        expect(cut.stderr).toContain(`bucket lock missing on staging/${folder}/: deleting ${old}`);
        // Put back, so the run repeated after the rule is restored finds it again.
        expect(cut.stdout.trim().split("\n").slice(-2)).toEqual([
          `DELETE b/${old}`,
          `PUT b/${old}`,
        ]);
        const unknown = lockCheck("409", { listed: true, folder, older, oldCode: "500" });
        expect(unknown.status).toBe(1);
        expect(unknown.stderr).toContain(`deleting ${old} answered HTTP 500`);
      }
    },
  );

  it("[P5-12] R2 bucket lock: no canary of 29 days ago is fine on a new host, and on one that was down that night", () => {
    // New: every canary is younger, whatever dumps there are (the wal/ canary started later than the dumps).
    const fresh = lockCheck("409", { listed: true, older: ["2026-11-19"], oldDumps: true });
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stdout).not.toContain("2026-11-18");
    expect(fresh.stderr).toContain("no canary is 29 days old yet");
    // Restored after an outage: older canaries, but nothing at all was stored that night.
    const down = lockCheck("409", { listed: true, older: ["2026-11-15"] });
    expect(down.status, down.stderr).toBe(0);
    expect(down.stdout).not.toContain("DELETE b/staging/dumps/.lock-canary-2026-11-18");
    expect(down.stderr).toContain("no backup ran on 2026-11-18");
  });

  it("[P5-12] R2 bucket lock: a canary of 29 days ago that is gone while that day's dumps are there fails the run", () => {
    const r = lockCheck("409", {
      listed: true,
      folder: "wal",
      older: ["2026-11-15"],
      oldDumps: true,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("staging/wal/.lock-canary-2026-11-18 is gone");
    expect(r.stderr).toContain("something deleted it, or that night's run was cut off");
  });

  it("[P5-12] R2 bucket lock: the host records the date of every canary it uploaded, for 35 days", () => {
    expect(lockCheck("409").record).toEqual(["2026-12-17"]);
    // The same run again changes nothing; a rebuilt host takes over what the bucket still has.
    expect(lockCheck("409", { listed: true, record: ["2026-12-17"] }).record).toEqual([
      "2026-12-17",
    ]);
    const rebuilt = lockCheck("409", { listed: true, older: ["2026-11-11", "2026-11-20", "2026-12-16"] }); // prettier-ignore
    expect(rebuilt.record).toEqual(["2026-11-20", "2026-12-16", "2026-12-17"]);
    // The 35-day lifecycle deletes the oldest: they leave the record, and are never missed.
    const older = ["2026-11-18", "2026-12-16"];
    const aged = lockCheck("409", { listed: true, older, record: ["2026-11-01", "2026-11-12", "2026-11-17", ...older] }); // prettier-ignore
    expect(aged.status, aged.stderr).toBe(0);
    expect(aged.record).toEqual(["2026-11-12", "2026-11-17", "2026-11-18", "2026-12-16", "2026-12-17"]); // prettier-ignore
  });

  it("[P5-12] R2 bucket lock: a recorded canary that is gone fails the run, also when that day's dumps are gone too", () => {
    for (const folder of ["dumps", "wal"] as const) {
      // The rule was cut and day 29 deleted, canary and dumps: it no longer reads as "no backup ran that night".
      const record = ["2026-11-17", "2026-11-18", "2026-12-16"];
      const gone = lockCheck("409", { listed: true, folder, older: ["2026-11-17", "2026-12-16"], record }); // prettier-ignore
      expect(gone.status).toBe(1);
      expect(gone.stderr).toContain(`gone from staging/${folder}/: 2026-11-18;`);
      expect(gone.record).toContain("2026-11-18"); // still missing tomorrow
      // Not only day 29: any younger one is noticed the same night.
      const young = lockCheck("409", { listed: true, folder, older: ["2026-11-18"], record: ["2026-11-18", "2026-12-01", "2026-12-16"] }); // prettier-ignore
      expect(young.status).toBe(1);
      expect(young.stderr).toContain(`gone from staging/${folder}/: 2026-12-01 2026-12-16;`);
    }
  });

  it("[P5-12] R2 bucket lock: a night whose canary never went up is not recorded, so nothing is missed later", () => {
    const failed = lockCheck("409", { putFails: true, record: ["2026-12-16"] });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("could not upload the bucket lock canary");
    expect(failed.record).toEqual(["2026-12-16"]);
    // 12 and 13 December failed: the nights around them are there.
    const kept = ["2026-11-18", "2026-12-11", "2026-12-14"];
    const later = lockCheck("409", { listed: true, older: kept, record: kept });
    expect(later.status, later.stderr).toBe(0);
  });

  it("[P5-12] R2 bucket lock: a night cut off before its canary still fails 29 days later when its dumps are there", () => {
    const r = lockCheck("409", { listed: true, record: ["2026-11-15"], oldDumps: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("staging/dumps/.lock-canary-2026-11-18 is gone");
    // A record that starts later: a new host or bucket, whatever dumps there are.
    const fresh = lockCheck("409", { listed: true, older: ["2026-11-19"], record: ["2026-11-19"], oldDumps: true }); // prettier-ignore
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stderr).toContain("no canary is 29 days old yet");
  });

  it.each([
    ["a date after today", ["2999-99-99"], ["2026-11-18"]],
    ["tomorrow", ["2026-12-18"], ["2026-11-18"]],
    ["garbage", ["garbage", "2026-13-01"], ["2026-11-18"]],
    ["nothing", [""], ["2026-11-18"]],
    ["a broken line between good ones", ["2026-11-18", "2026-1", "2026-12-16"], ["2026-11-18", "2026-12-16"]], // prettier-ignore
  ])(
    "[P5-12] R2 bucket lock: a malformed record (%s) is made again from the bucket, and the journal says so",
    (_what, record, older) => {
      const r = lockCheck("409", { listed: true, older, record });
      expect(r.status, r.stderr).toBe(0);
      expect(r.record).toEqual([...older, "2026-12-17"]);
      expect(r.stderr).toMatch(/WARNING: .*lock-canaries-dumps (had lines that are not|was empty)/);
      // Good lines still count: only the broken ones are dropped.
      if (record.length === 3) {
        const gone = lockCheck("409", { listed: true, older: ["2026-11-18"], record });
        expect(gone.status).toBe(1);
        expect(gone.stderr).toContain("gone from staging/dumps/: 2026-12-16;");
      }
    },
  );

  it("[P5-12] R2 bucket lock: a missing record is started from the bucket and logged; one that can't be written fails the run", () => {
    expect(lockCheck("409", { listed: true, older: ["2026-11-18"] }).stderr).toContain("lock-canaries-dumps: starting it from the canaries in the bucket"); // prettier-ignore
    const r = run(
      'MOZ_DATA_ROOT="$1/none"; ensure_canary() { record_canaries "$@" "$3"; }; S3_PROVIDER=r2; check_bucket_lock staging dumps 2026-12-17',
      [mkdtempSync(path.join(tmp, "norecord-")).replaceAll("\\", "/")],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("could not write");
  });

  it("[P5-12] bucket lock: only dumps and wal are lock folders; anything else is refused", () => {
    for (const folder of ["basebackups_005", "dumps wal", "", "wal/"]) {
      const r = run('check_bucket_lock staging "$1" 2026-12-17', [folder]);
      expect(r.status, folder).toBe(1);
      expect(r.stderr).toContain("unknown lock folder");
    }
  });

  it("[P5-12] B2: no bucket lock canary (Object Lock answers a delete with a delete marker)", () => {
    const r = lockCheck("204", { provider: "b2" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("[P5-12] R2: a stored object is checked by size and MD5 ETag only (no version listing)", () => {
    const r = run('check_stored "$1" 100 "$2" "" "$3"', [
      KEY,
      MD5,
      listXml([{ key: KEY, size: 100, etag: MD5 }]),
    ]);
    expect(r.status).toBe(0);
  });
});

describe("[P0-15] restore checks stay in step with the migrations", () => {
  it("[P0-15] checks.sql exempts from RLS exactly the tables migrations declare global (plus PostGIS)", () => {
    const sql = readFileSync(path.join(root, "infra", "backup", "checks.sql"), "utf8");
    const listed = /relname NOT IN \(([^)]*)\)/.exec(sql)?.[1] ?? "";
    const exempt = [...listed.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    const files = readdirSync(path.join(root, "drizzle"))
      .filter((f) => f.endsWith(".sql"))
      .map((name) => ({ name, sql: readFileSync(path.join(root, "drizzle", name), "utf8") }));
    const globals = [...rlsState(files).global.keys()];
    expect(exempt).toEqual([...globals, "spatial_ref_sys"].sort());
  });

  it("[P5-07] checks.sql allow-lists every SECURITY DEFINER function a narrow role owns (KI-350)", () => {
    // Replays the migrations in order (create, owner change, drop) to find the live definers and
    // their owners; moz_rls-owned helpers need no entry. CI's backup drills catch a miss too, but
    // only after a full integration run: this catches it in `pnpm check`.
    const files = readdirSync(path.join(root, "drizzle"))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const definer = new Map<string, boolean>();
    const owner = new Map<string, string>();
    const statement =
      /CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?(\w+)\s*\(([\s\S]*?)\bAS \$|ALTER FUNCTION (?:public\.)?(\w+)\s*\([^)]*\)\s*OWNER TO (\w+)|DROP FUNCTION (?:IF EXISTS )?(?:public\.)?(\w+)/g;
    for (const f of files) {
      const sql = readFileSync(path.join(root, "drizzle", f), "utf8").replace(/--[^\n]*/g, "");
      for (const m of sql.matchAll(statement)) {
        if (m[1]) definer.set(m[1], /SECURITY DEFINER/.test(m[2] ?? ""));
        else if (m[3]) owner.set(m[3], m[4] ?? "");
        else if (m[5]) {
          definer.delete(m[5]);
          owner.delete(m[5]);
        }
      }
    }
    const checks = readFileSync(path.join(root, "infra", "backup", "checks.sql"), "utf8");
    const allowed = new Map<string, Set<string>>();
    for (const part of checks.split("pg_get_userbyid(proowner) = '").slice(1)) {
      const role = part.slice(0, part.indexOf("'"));
      const body = part.split(/\bOR \(/)[0] ?? "";
      const names = allowed.get(role) ?? new Set<string>();
      for (const n of body.matchAll(/'(\w+)'/g)) if (n[1] !== role) names.add(n[1] ?? "");
      allowed.set(role, names);
    }
    const missing = [...definer]
      .filter(([, isDefiner]) => isDefiner)
      .map(([name]) => ({ name, role: owner.get(name) ?? "(no OWNER TO)" }))
      .filter(({ name, role }) => role !== "moz_rls" && !allowed.get(role)?.has(name))
      .map(({ name, role }) => `${role}.${name}`);
    expect(missing).toEqual([]);
  });
});

describe("[P0-15] systemd units", () => {
  const unit = (name: string): string =>
    readFileSync(path.join(root, "infra", "host", "files", "systemd", name), "utf8");

  it("[P0-15] the service runs moz-backup with a private /tmp, a read-only system and umask 077", () => {
    const s = unit("moz-backup@.service");
    expect(s).toMatch(/^ExecStart=\/usr\/local\/sbin\/moz-backup run %i$/m);
    for (const line of [
      "Type=oneshot",
      "UMask=0077",
      "PrivateTmp=yes",
      "ProtectSystem=strict",
      "ReadWritePaths=/var/lib/moz /run/lock",
      "NoNewPrivileges=yes",
    ]) {
      expect(s).toContain(`\n${line}\n`);
    }
  });

  it("[P0-15] the timer fires nightly at 02:30 London time and catches up after downtime", () => {
    const t = unit("moz-backup@.timer");
    expect(t).toMatch(/^OnCalendar=\*-\*-\* 02:30:00 Europe\/London$/m);
    expect(t).toMatch(/^Persistent=true$/m);
    expect(t).toMatch(/^WantedBy=timers.target$/m);
  });
});

// Skipped on Windows: Git for Windows' `install -d -m 0700` fails (NTFS). Runs in CI (Linux) and on macOS.
// Each test spawns the real bash script (twice for wal-off/wal-on): ~1–2 s alone, over 5 s in the parallel unit run
// on a busy laptop, so the block has its own timeout (KI-127; never the global testTimeout).
describe.skipIf(process.platform === "win32")(
  "[P0-15] D2: base backups, the archive-off lever and the nightly measurements",
  { timeout: 30_000 },
  () => {
    /** Runs `dispatch` with the container calls stubbed: heartbeats/metrics/wal-g are logged to stdout. */
    const dispatch = (
      cmd: string,
      opts: { walg?: number; walgEnv?: boolean; leverDir?: boolean } = {},
    ): Run & { etc: string } => {
      const etc = mkdtempSync(path.join(tmp, "etc-"));
      const data = mkdtempSync(path.join(tmp, "data-"));
      if (opts.leverDir !== false)
        mkdirSync(path.join(etc, "staging", "backup-lever"), { recursive: true });
      mkdirSync(path.join(etc, "staging", "walg"), { recursive: true });
      if (opts.walgEnv)
        writeFileSync(path.join(etc, "staging", "walg", "walg.env"), "AWS_REGION='x'\n");
      const r = run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2"
       heartbeat() { echo "heartbeat $2"; }
       metric() { echo "metric $2 $3"; }
       WALG_RC=$3 CMD=$4
       walg_exec() { echo "walg $*"; return "$WALG_RC"; }
       dispatch "$CMD" staging`,
        [etc.replaceAll("\\", "/"), data.replaceAll("\\", "/"), String(opts.walg ?? 0), cmd],
      );
      return { ...r, etc };
    };
    const lever = (etc: string): string => path.join(etc, "staging", "backup-lever", "archive-off");

    it("[P0-15] base: wal-g backup-push in the container, then heartbeat backup:base", () => {
      const r = dispatch("base");
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("walg staging backup-push\nheartbeat base\n");
    });

    it("[P0-15] base: a failed wal-g writes backup:base-failed (health.backup alerts at once)", () => {
      const r = dispatch("base", { walg: 1 });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("walg staging backup-push\nheartbeat base-failed\n");
      expect(r.stderr).toContain("FAILED: base (staging)");
    });

    it("[P0-15] wal-off sets the lever; wal-on removes it and takes a base backup straight away", () => {
      const off = dispatch("wal-off");
      expect(off.status).toBe(0);
      expect(readdirSync(path.dirname(lever(off.etc)))).toEqual(["archive-off"]);
      expect(off.stderr).toContain("WAL archiving is OFF for staging");

      const etc = off.etc;
      writeFileSync(path.join(etc, "staging", "walg", "walg.env"), "AWS_REGION='x'\n");
      const on = run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2"
       heartbeat() { echo "heartbeat $2"; }
       L="$1/staging/backup-lever/archive-off"
       walg_exec() {
         if [[ $2 == cluster-id ]]; then [[ -e $L ]] || echo "lever gone too early" >&2; echo 7588261234567890123; return; fi
         [[ -e $L ]] && echo "lever still set"; echo "walg $*"
       }
       dispatch wal-on staging`,
        [etc.replaceAll("\\", "/"), mkdtempSync(path.join(tmp, "data-")).replaceAll("\\", "/")],
      );
      expect(on.status).toBe(0);
      expect(on.stdout).toBe("walg staging backup-push\nheartbeat base\n");
      expect(on.stderr).not.toContain("lever gone too early");
      expect(readdirSync(path.dirname(lever(etc)))).toEqual(["wal-folder"]);
    });

    const ID = "7588261234567890123";
    /** \`cmd\` with wal-g's settings and the lever in place; \`cluster-id\` prints \`id\` and exits \`rc\`. */
    const folderRun = (
      cmd: string,
      o: { rc?: number; id?: string; folder?: string; base?: number; fails?: number },
    ): Run & { folder: string | null; leverSet: boolean } => {
      const etc = mkdtempSync(path.join(tmp, "etc-"));
      const dir = path.join(etc, "staging", "backup-lever");
      mkdirSync(dir, { recursive: true });
      mkdirSync(path.join(etc, "staging", "walg"), { recursive: true });
      writeFileSync(path.join(etc, "staging", "walg", "walg.env"), "AWS_REGION='x'\n");
      writeFileSync(path.join(dir, "archive-off"), "");
      if (o.folder !== undefined) writeFileSync(path.join(dir, "wal-folder"), `${o.folder}\n`);
      const r = run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2" RC="$3" ID="$4" BASE="$5" FAILS="$6" ASKED="$2/asked"
       sleep() { echo "sleep" >&2; }
       heartbeat() { echo "heartbeat $2"; }
       load_creds() { :; }; check_key() { :; }; backup_db() { :; }; check_bucket_lock() { :; }
       record_metrics() { :; }; drill_due() { return 1; }
       walg_exec() {
         if [[ $2 == cluster-id ]]; then
           echo x >>"$ASKED"; (($(wc -l <"$ASKED") > FAILS)) || return 1
           echo "$ID"; return "$RC"
         fi; echo "walg $*"; return "$BASE"
       }
       dispatch ${cmd} staging`,
        [
          etc.replaceAll("\\", "/"),
          mkdtempSync(path.join(tmp, "data-")).replaceAll("\\", "/"),
          String(o.rc ?? 0),
          o.id ?? ID,
          String(o.base ?? 0),
          String(o.fails ?? 0),
        ],
      );
      const files = readdirSync(dir);
      const folder = files.includes("wal-folder")
        ? readFileSync(path.join(dir, "wal-folder"), "utf8")
        : null;
      return { ...r, folder, leverSet: files.includes("archive-off") };
    };

    it("[P5-12] wal-on starts a new <cluster id>-<UTC stamp> folder every time, world-readable, before the base backup", () => {
      const r = folderRun("wal-on", { folder: `${ID}-20250101T000000Z` });
      expect(r.status).toBe(0);
      expect(r.folder).toMatch(new RegExp(`^${ID}-20\\d{6}T\\d{6}Z\n$`));
      expect(r.folder).not.toContain("20250101T000000Z");
      expect(r.leverSet).toBe(false);
      expect(r.stdout).toBe("walg staging backup-push\nheartbeat base\n");
      expect(r.stderr).toContain(`new WAL folder: staging/wal/${ID}-`);
      // A base backup that fails right after the switch alerts at once.
      const failed = folderRun("wal-on", { base: 1 });
      expect(failed.status).toBe(1);
      expect(failed.stdout).toContain("heartbeat base-failed");
    });

    it("[P5-12] wal-on with an older Postgres image (exit 64) goes back to <env>/wal/ without a folder", () => {
      const r = folderRun("wal-on", { rc: 64, id: "", folder: `${ID}-20250101T000000Z` });
      expect(r.status).toBe(0);
      expect(r.folder).toBeNull();
      expect(r.leverSet).toBe(false);
      expect(r.stdout).toBe("walg staging backup-push\nheartbeat base\n");
    });

    it.each([
      ["the container doesn't answer", { rc: 1, id: "" }],
      ["the id is malformed", { id: "../x" }],
    ])("[P5-12] wal-on changes nothing when %s: lever kept, old folder kept, alert", (_what, o) => {
      const r = folderRun("wal-on", { ...o, folder: `${ID}-20250101T000000Z` });
      expect(r.status).toBe(1);
      expect(r.leverSet).toBe(true);
      expect(r.folder).toBe(`${ID}-20250101T000000Z\n`);
      expect(r.stdout).toBe("heartbeat base-failed\n");
    });

    it.each([
      ["no folder was chosen", {}, false],
      ["the running Postgres uses its folder", { folder: `${ID}-20250101T000000Z` }, false],
      [
        "an older image ignores the folder",
        { rc: 64, id: "", folder: `${ID}-20250101T000000Z` },
        true,
      ],
      ["the folder is another cluster's", { folder: "7588269999999999999-20250101T000000Z" }, true],
    ])(
      "[P5-12] the nightly run and the weekly base backup check the folder: %s",
      (_what, o, alerts) => {
        for (const [cmd, done] of [
          ["run", "heartbeat dump\n"],
          ["base", "walg staging backup-push\nheartbeat base\n"],
        ] as const) {
          const r = folderRun(cmd, o);
          expect(r.status, cmd).toBe(0);
          expect(r.stdout, cmd).toBe(alerts ? `${done}heartbeat base-failed\n` : done);
          expect(r.stderr.includes("run 'moz-backup wal-on staging'"), cmd).toBe(alerts);
        }
      },
    );

    it("[P5-12] one failed answer about the cluster is asked again; an old image or another cluster alerts at once", () => {
      const folder = `${ID}-20250101T000000Z`;
      const sleeps = (r: Run) => r.stderr.split("\n").filter((l) => l === "sleep").length;
      const once = folderRun("run", { folder, fails: 1 });
      expect(once.stdout).toBe("heartbeat dump\n");
      expect(sleeps(once)).toBe(1);
      const twice = folderRun("run", { folder, fails: 2 });
      expect(twice.stdout).toBe("heartbeat dump\nheartbeat base-failed\n");
      expect(sleeps(twice)).toBe(1);
      for (const o of [{ rc: 64, id: "" }, { id: "7588269999999999999" }]) {
        const r = folderRun("run", { folder, ...o });
        expect(r.stdout).toBe("heartbeat dump\nheartbeat base-failed\n");
        expect(sleeps(r)).toBe(0);
      }
    });

    it("[P0-15] wal-on refuses before the deploy has written wal-g's settings (H-42), keeping the lever", () => {
      const r = dispatch("wal-on");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("no wal-g settings for staging yet");
      expect(r.stdout).not.toContain("walg");
    });

    it("[P0-15] wal-off refuses before init-env has made the lever directory", () => {
      const r = dispatch("wal-off", { leverDir: false });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("run moz-deploy init-env staging first");
    });

    const page = (sizes: number[], next?: string): string =>
      `<ListBucketResult><IsTruncated>${next ? "true" : "false"}</IsTruncated>${
        next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""
      }${sizes.map((n, i) => `<Contents><Key>staging/wal/${String(i)}</Key><Size>${String(n)}</Size></Contents>`).join("\n")}</ListBucketResult>`;

    it("[P0-15] sums a listing page and returns the continuation token (decoded), or - on the last page", () => {
      expect(run("xml_list_page", [], page([10, 20, 3_000_000_000])).stdout).toBe(
        "3000000030 3 -\n",
      );
      expect(run("xml_list_page", [], page([5], "1abc+/=&amp;x")).stdout).toBe("5 1 1abc+/=&x\n");
      expect(run("xml_list_page", [], page([])).stdout).toBe("0 0 -\n");
      // Truncated without a token: refused rather than an endless loop.
      expect(run("xml_list_page", [], page([1]).replace("false", "true")).status).toBe(1);
    });

    it("[P0-15] storage_bytes follows continuation tokens across pages and sums every object", () => {
      const r = run(
        `calls=0
       s3() { calls=$((calls+1)); local a="$*"
         if [[ $a == *continuation-token=T2* ]]; then cat "$TMPP/p3"
         elif [[ $a == *continuation-token=T1* ]]; then cat "$TMPP/p2"
         else cat "$TMPP/p1"; fi; }
       export TMPP="$1"
       storage_bytes staging`,
        [
          (() => {
            const d = mkdtempSync(path.join(tmp, "pages-"));
            writeFileSync(path.join(d, "p1"), page([100, 200], "T1"));
            writeFileSync(path.join(d, "p2"), page([300], "T2"));
            writeFileSync(path.join(d, "p3"), page([400, 500]));
            return d.replaceAll("\\", "/");
          })(),
        ],
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("1500 5\n");
    });

    it("[P0-15] metric accepts only the two names and whole numbers (no SQL from a value)", () => {
      const m = (name: string, value: string): Run =>
        run('pg_exec() { echo "SQL $*" >&2; }; metric staging "$1" "$2"', [name, value]);
      expect(m("storage", "1500").stderr).toContain("record_backup_metric('backup:storage', 1500)");
      expect(m("key-expiry", "0").status).toBe(0);
      expect(m("dump", "1").status).toBe(1);
      expect(m("storage", "1); DROP TABLE x; --").status).toBe(1);
      expect(m("storage", "-1").status).toBe(1);
      expect(m("storage", "").status).toBe(1);
    });

    /** drill_due with the database's answer stubbed; `day` is the UK day of the month the fallback rule sees. */
    const drillDue = (answer: string, day: string, rc = 0): Run =>
      run(
        `ANSWER=$1 DAY=$2 RC=$3
       pg_exec() { printf '%s\\n' "$ANSWER"; return "$RC"; }
       date() { echo "$DAY"; }
       if drill_due staging; then echo due; else echo no; fi`,
        [answer, day, String(rc)],
      );

    it("[P5-12] the drill is due by age (fu-A-p512host F): 28 days or never, whatever the day of the month", () => {
      expect(drillDue("due", "15").stdout).toBe("due\n");
      expect(drillDue("never", "15").stdout).toBe("due\n");
      expect(drillDue("recent", "01").stdout).toBe("no\n");
    });

    it("[P5-12] an unexpected answer (the future, nothing, an error) falls back to the 1st and says so", () => {
      for (const [answer, rc] of [
        ["future", 0],
        ["", 0],
        ["due\ndue", 0],
        ["due", 2],
      ] as const) {
        const first = drillDue(answer, "01", rc);
        expect(first.stdout, answer).toBe("due\n");
        expect(first.stderr).toMatch(/drill's age is unknown/);
        expect(drillDue(answer, "02", rc).stdout, answer).toBe("no\n");
      }
    });

    it("[P0-15] a failed storage reading after a good dump only warns: no backup:dump-failed", () => {
      const etc = mkdtempSync(path.join(tmp, "etc-"));
      const r = run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2"
       load_creds() { :; }; check_key() { KEY_EXPIRES=0; }
       backup_db() { echo "dump $2"; }
       heartbeat() { echo "heartbeat $2"; }
       storage_bytes() { die "listing failed"; }
       drill_due() { false; }
       dispatch run staging`,
        [etc.replaceAll("\\", "/"), mkdtempSync(path.join(tmp, "data-")).replaceAll("\\", "/")],
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("dump moz\nheartbeat dump\n");
      expect(r.stderr).toContain("WARNING: could not record the storage total");
    });

    it("[P5-12] run: a missing bucket lock on <env>/dumps/ after the dumps writes backup:dump, then backup:dump-failed", () => {
      const etc = mkdtempSync(path.join(tmp, "etc-"));
      const r = run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2"
       load_creds() { S3_PROVIDER=r2; }; check_key() { KEY_EXPIRES=0; }
       backup_db() { echo "dump $2"; }
       heartbeat() { echo "heartbeat $2"; }
       list_objects() { echo "<ListBucketResult></ListBucketResult>"; }
       put_object() { echo "put $2" >&2; }
       delete_object() { echo 204; }
       drill_due() { false; }
       dispatch run staging`,
        [etc.replaceAll("\\", "/"), mkdtempSync(path.join(tmp, "data-")).replaceAll("\\", "/")],
      );
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("dump moz\nheartbeat dump\nheartbeat dump-failed\n");
      expect(r.stderr).toMatch(/put staging\/dumps\/\.lock-canary-\d{4}-\d{2}-\d{2}\n/);
      expect(r.stderr).toContain("bucket lock missing on staging/dumps/");
      expect(r.stderr).toContain("bucket lock missing on staging/wal/"); // the first one doesn't hide the second
      expect(r.stderr).not.toContain("FAILED: dump");
      expect(r.stderr).toMatch(/the dumps of staging are uploaded and checked, but the bucket lock check failed on: staging\/dumps\/ staging\/wal\/ .*\n$/); // prettier-ignore
    });

    it("[P5-12] run (C-232): the bucket lock is checked on <env>/dumps/ and <env>/wal/", () => {
      const etc = mkdtempSync(path.join(tmp, "etc-"));
      const run_ = (walCode: string): Run =>
        run(
          `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2" WALCODE="$3"
       load_creds() { S3_PROVIDER=r2; }; check_key() { KEY_EXPIRES=0; }
       backup_db() { echo "dump $2"; }
       heartbeat() { echo "heartbeat $2"; }
       list_objects() { echo "<ListBucketResult></ListBucketResult>"; }
       put_object() { echo "put $2" >&2; }
       delete_object() { case $1 in */wal/*) echo "$WALCODE" ;; *) echo 409 ;; esac; }
       record_metrics() { :; }
       drill_due() { false; }
       dispatch run staging`,
          [
            etc.replaceAll("\\", "/"),
            mkdtempSync(path.join(tmp, "data-")).replaceAll("\\", "/"),
            walCode,
          ],
        );
      const ok = run_("409");
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toBe("dump moz\nheartbeat dump\n");
      expect(ok.stderr).toMatch(/put staging\/dumps\/\.lock-canary-\d{4}-\d{2}-\d{2}\n/);
      expect(ok.stderr).toMatch(/put staging\/wal\/\.lock-canary-\d{4}-\d{2}-\d{2}\n/);
      expect(ok.stderr).toContain("bucket lock on staging/dumps/ holds");
      expect(ok.stderr).toContain("bucket lock on staging/wal/ holds");
      // The WAL lock gone: the run fails (backup:dump-failed) though the dumps are safe, so the alert fires.
      const gone = run_("204");
      expect(gone.status).toBe(1);
      expect(gone.stdout).toBe("dump moz\nheartbeat dump\nheartbeat dump-failed\n");
      expect(gone.stderr).toContain("bucket lock missing on staging/wal/");
    });

    /** `run <env>` on R2 with an empty bucket; PUTs, dumps and warnings are in stderr, in order. */
    const nightly = (env: string, stubs: string): Run =>
      run(
        `MOZ_ETC_ROOT="$1" MOZ_DATA_ROOT="$2" DUMPED=0
       load_creds() { S3_PROVIDER=r2; }; check_key() { KEY_EXPIRES=0; }
       backup_db() { DUMPED=1; echo "dump $2" >&2; }
       heartbeat() { echo "heartbeat $2"; }
       list_objects() { echo "<ListBucketResult></ListBucketResult>"; }
       put_object() { echo "put $2" >&2; }
       delete_object() { echo 409; }
       record_metrics() { :; }; drill_due() { false; }
       ${stubs}
       dispatch run ${env}`,
        [mkdtempSync(path.join(tmp, "etc-")), mkdtempSync(path.join(tmp, "data-"))].map((d) =>
          d.replaceAll("\\", "/"),
        ),
      );

    it("[P5-12] run: with a lock problem the night goes on (WAL folder, metrics, drill), then fails; a failed dump stops it", () => {
      const rest = `check_wal_folder() { echo "wal folder"; }; record_metrics() { echo metrics; }
         drill_due() { :; }; drill() { echo drill; }`;
      const lock = nightly("staging", `delete_object() { echo 204; }; ${rest}`);
      expect(lock.status).toBe(1);
      expect(lock.stdout).toBe(
        "heartbeat dump\nheartbeat dump-failed\nwal folder\nmetrics\ndrill\nheartbeat restore-drill\n",
      );
      const dump = nightly("staging", `backup_db() { die "pg_dump failed"; }; ${rest}`);
      expect(dump.status).toBe(1);
      expect(dump.stdout).toBe("heartbeat dump-failed\n");
      expect(dump.stderr).toContain("FAILED: dump (staging)");
      // The alert can't be written: the run fails all the same.
      const mute = nightly("staging", `delete_object() { echo 204; }; heartbeat() { echo "heartbeat $2"; [[ $2 != dump-failed ]]; }; ${rest}`); // prettier-ignore
      expect(mute.status).toBe(1);
      expect(mute.stdout).toContain("wal folder\nmetrics\ndrill\n");
      expect(mute.stderr).toContain("could not record backup:dump-failed");
      // [W6 417] It is tried once more at the end of the night, and that is enough.
      const late = nightly("staging", `delete_object() { echo 204; }; tries=0; heartbeat() { echo "heartbeat $2"; [[ $2 != dump-failed ]] || (( ++tries > 1 )); }; ${rest}`); // prettier-ignore
      expect(late.status).toBe(1);
      expect(late.stdout.match(/heartbeat dump-failed/g)).toHaveLength(2);
      expect(late.stdout).toMatch(/drill\n(?:heartbeat restore-drill\n)?heartbeat dump-failed\n$/);
      expect(late.stderr).not.toContain("tried twice");
      // A drill that dies doesn't skip it.
      const dies = nightly("staging", `delete_object() { echo 204; }; tries=0; heartbeat() { echo "heartbeat $2"; [[ $2 != dump-failed ]] || (( ++tries > 1 )); }; ${rest}; cmd_drill() { STAGE=drill; die "drill broke"; }`); // prettier-ignore
      expect(dies.status).toBe(1);
      expect(dies.stderr).toContain("drill broke");
      expect(dies.stdout.match(/heartbeat dump-failed/g)).toHaveLength(2);
      expect(dies.stdout).toContain("heartbeat drill-failed");
    });

    it("[P5-12] a record file half written by a run that was killed is cleaned up by the next one", () => {
      const data = mkdtempSync(path.join(tmp, "data-"));
      mkdirSync(path.join(data, "staging"));
      for (const f of [".lock-canaries.a1B2c3", "lock-canaries-dumps"]) writeFileSync(path.join(data, "staging", f), ""); // prettier-ignore
      const r = run('MOZ_DATA_ROOT="$1"; prepare staging', [data.replaceAll("\\", "/")]);
      expect(r.status, r.stderr).toBe(0);
      expect(readdirSync(path.join(data, "staging")).sort()).toEqual(["backup-work", "lock-canaries-dumps"]); // prettier-ignore
    });

    it("[P5-12] run: both canaries are uploaded before the first dump, so a night cut off after it has them", () => {
      const cut = nightly(
        "production",
        `backup_db() { echo "dump $2" >&2; [[ $2 != umami ]] || die "cut off"; }`,
      );
      expect(cut.status).toBe(1);
      expect(cut.stdout).toBe("heartbeat dump-failed\n");
      const steps = cut.stderr.split("\n").filter((l) => /^(put|dump) /.test(l));
      expect(steps.map((l) => l.replace(/\d{4}-\d{2}-\d{2}$/, "<today>"))).toEqual([
        "put production/dumps/.lock-canary-<today>",
        "put production/wal/.lock-canary-<today>",
        "dump moz",
        "dump umami",
      ]);
    });

    it.each([
      ["the upload fails", `put_object() { ((DUMPED)) || return 1; echo "put $2" >&2; }`],
      ["the listing fails", `list_objects() { ((DUMPED)) || return 1; echo "<x></x>"; }`],
      ["the upload dies", `put_object() { ((DUMPED)) || die "odd answer"; echo "put $2" >&2; }`],
    ])("[P5-12] run: %s before the dumps: only a warning; the check after them decides", (_what, stub) => {
      const ok = nightly("staging", stub);
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toBe("heartbeat dump\n");
      expect(ok.stderr.match(/WARNING: no bucket lock canary in staging\/(dumps|wal)\/ yet/g)).toHaveLength(2);
      expect(ok.stderr.indexOf("WARNING")).toBeLessThan(ok.stderr.indexOf("dump moz"));
      expect(ok.stderr.indexOf("put staging/dumps/")).toBeGreaterThan(ok.stderr.indexOf("dump moz"));
      // Still failing after the dumps: the run fails, as before.
      const bad = nightly("staging", "put_object() { return 1; }");
      expect(bad.status).toBe(1);
      expect(bad.stdout).toBe("heartbeat dump\nheartbeat dump-failed\n");
      expect(bad.stderr).toContain("could not upload the bucket lock canary staging/dumps/");
    }); // prettier-ignore

    it("[P5-12] run: a stalled bucket holds the dumps up for a minute per request, not an hour; later uploads keep their limit", () => {
      const r = nightly(
        "staging",
        `put_object() { echo "put $2 max $UPLOAD_MAX_SECONDS" >&2; ((DUMPED)); }
         list_objects() { echo "list max $LIST_MAX_SECONDS" >&2; echo "<x></x>"; }`,
      );
      expect(r.status, r.stderr).toBe(0);
      const [before = "", after = ""] = r.stderr.split("dump moz\n");
      expect(before.match(/max \d+/g)).toEqual(["max 60", "max 60", "max 60", "max 60"]);
      expect(new Set(after.match(/max \d+/g))).toEqual(new Set(["max 120", "max 3600"]));
      // The limits reach curl.
      const s3 = run(
        `s3() { echo "$*"; }; S3_ENDPOINT=e S3_BUCKET=b LIST_MAX_SECONDS=7; list_objects k`,
      );
      expect(s3.stdout).toContain("--max-time 7 ");
    });
    it("[P0-15] the base-backup timer fires Sundays 03:30 London time; its service runs moz-backup base", () => {
      const dir = path.join(root, "infra", "host", "files", "systemd");
      const svc = readFileSync(path.join(dir, "moz-basebackup@.service"), "utf8");
      const timer = readFileSync(path.join(dir, "moz-basebackup@.timer"), "utf8");
      expect(svc).toMatch(/^ExecStart=\/usr\/local\/sbin\/moz-backup base %i$/m);
      for (const line of [
        "UMask=0077",
        "PrivateTmp=yes",
        "ProtectSystem=strict",
        "NoNewPrivileges=yes",
      ]) {
        expect(svc).toContain(`\n${line}\n`);
      }
      expect(timer).toMatch(/^OnCalendar=Sun \*-\*-\* 03:30:00 Europe\/London$/m);
      expect(timer).toMatch(/^Persistent=true$/m);
      const harden = readFileSync(path.join(root, "infra", "host", "harden.sh"), "utf8");
      expect(harden).toContain("moz-basebackup@.service moz-basebackup@.timer");
    });
  },
);
