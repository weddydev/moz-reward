import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildEnv, parseConfig, ROLES } from "./deploy-env.mjs";
import { findBash } from "./lib/find-bash";

/**
 * P0-15 B2: the root helper `infra/host/moz-deploy` is the only thing CI can run on the VPS (forced command →
 * sudo, request in SSH_ORIGINAL_COMMAND). These tests source it in bash and drive its pure functions: request
 * validation (the allowlist) and env-file rendering (what a caller may put in a root-only env file).
 */
/** An R2 S3 endpoint and key pair in R2's formats (made up; the account id is 32 hex, the secret 64). */
const R2_ENDPOINT = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";
const R2_ID = "a".repeat(32);
const R2_SECRET = "b".repeat(64);
const root = path.resolve(import.meta.dirname, "..");
const helper = path
  .resolve(import.meta.dirname, "..", "infra", "host", "moz-deploy")
  .replaceAll("\\", "/");

const bash = findBash();

type Run = { status: number | null; stdout: string; stderr: string };
function run(script: string, args: string[], input = ""): Run {
  const result = spawnSync(bash, ["-c", `source "$1"; shift; ${script}`, "_", helper, ...args], {
    input,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const check = (mode: "ci" | "admin", request: string): Run =>
  run('check_request "$1" "$2"; printf "%s\\n" "${REQ[@]}"', [mode, request]);

const render = (env: string, role: string, input: string): Run =>
  run('render_env "$1" "$2"', [env, role], input);

const SHA = "0123456789abcdef0123456789abcdef01234567";
const EX_USAGE = 64;
const EX_INPUT = 65;

describe("[P0-15] moz-deploy request validation", () => {
  it.each([
    `load staging ${SHA}`,
    `load production ${SHA}`,
    `release staging ${SHA}`,
    `release production ${SHA}`,
    "rollback staging",
    "rollback production",
    "write-env staging web",
    "write-env staging worker",
    "write-env staging caddy",
    "write-env staging origin-tls",
    "write-env production cloudflared",
    // P5-12 step F: staging has its own Tunnel.
    "write-env staging cloudflared",
    "write-env production umami",
    // P5-12 step D: the production post-deploy smoke (and staging's, by hand).
    "synthetic staging",
    "synthetic production",
  ])("[P0-15] CI may run %s", (request) => {
    const result = check("ci", request);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual(request.split(" "));
  });

  it.each([
    ["", "empty request"],
    ["init-env staging", "developer-only command"],
    ["bootstrap-db production", "developer-only command"],
    ["status staging", "developer-only command"],
    ["seed-reset staging", "developer/timer-only command (weekly demo reset, C-38)"],
    ["pin-backup staging", "developer-only command: CI can never move the backup endpoint"],
    ["pin-backup production", "developer-only command: CI can never move the backup endpoint"],
    [
      "pin-tunnel staging",
      "developer-only command: CI can never move an environment to another tunnel",
    ],
    ["pin-tunnel production", "developer-only command, production too"],
    ["deploy staging", "unknown command"],
    [`release dev ${SHA}`, "unknown environment"],
    [`release staging ${SHA.toUpperCase()}`, "upper-case SHA"],
    [`release staging ${SHA.slice(1)}`, "39-character SHA"],
    [`release staging ${SHA}0`, "41-character SHA"],
    [`release staging ${SHA} extra`, "extra argument"],
    ["release staging", "missing SHA"],
    [`load ${SHA}`, "load without an environment (images are per environment)"],
    [`load dev ${SHA}`, "load for an unknown environment"],
    [`load staging ${SHA} ${SHA}`, "load with an extra argument"],
    [`load staging ${SHA}; rm -rf /`, "shell metacharacters"],
    [`load $(id)`, "command substitution"],
    [`load staging ${SHA}\nrelease staging ${SHA}`, "newline (second command)"],
    [`load\tstaging ${SHA}`, "tab separator"],
    [`release  staging ${SHA}`, "double space"],
    [` load staging ${SHA}`, "leading space"],
    [`load staging ${SHA} `, "trailing space"],
    ["write-env staging umami", "Umami on staging"],
    ["write-env production origin-tls", "production is reached through the Tunnel"],
    ["write-env staging ../web", "path in role"],
    ["write-env staging postgres", "unknown role"],
    ["rollback", "missing environment"],
    [`load ${"a".repeat(200)}`, "over-long request"],
    ["LOAD " + SHA, "upper-case command"],
    ["synthetic", "synthetic checks without an environment"],
    ["synthetic dev", "synthetic checks for an unknown environment"],
    ["synthetic staging --base", "synthetic checks with an extra argument"],
    ["synthetic staging now", "synthetic checks with an extra word"],
  ])("[P0-15] CI is refused %j (%s)", (request) => {
    const result = check("ci", request);
    expect(result.status).toBe(EX_USAGE);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^moz-deploy: refused: /);
  });

  it.each([
    "init-env staging",
    "bootstrap-db production",
    "status staging",
    "seed-reset staging",
    "pin-backup staging",
    "pin-backup production",
    "pin-tunnel staging",
    "pin-tunnel production",
    `release staging ${SHA}`,
  ])("[P0-15] a developer may run %s", (request) => {
    expect(check("admin", request).status).toBe(0);
  });

  it.each([
    "init-env",
    "init-env qa",
    "status staging now",
    "shell",
    // Demo data never exists in production (assertSeedAllowed); the helper refuses before any container runs.
    "seed-reset production",
    "seed-reset",
    "seed-reset staging now",
    "pin-backup",
    "pin-backup staging now",
    "pin-tunnel",
    "pin-tunnel staging now",
  ])("[P0-15] a developer is refused %j", (request) => {
    expect(check("admin", request).status).toBe(EX_USAGE);
  });
});

describe("[P0-15] moz-deploy images are per environment", () => {
  // Staging and production images of one commit differ (APP_ENV and public keys are build arguments), and both
  // stacks share one host: the same tag must never name both.
  it("[P0-15] each environment has its own image repository and release directory", () => {
    const result = run(
      'for e in staging production; do image_ref "$e" "$1"; release_dir "$e" "$1"; done',
      [SHA],
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      `moz-rewards-staging:${SHA}`,
      `/var/lib/moz/releases/staging/${SHA}`,
      `moz-rewards-production:${SHA}`,
      `/var/lib/moz/releases/production/${SHA}`,
    ]);
  });
});

describe("[P0-15] moz-deploy env files", () => {
  const bcrypt = "$2a$14$" + "a".repeat(53);

  it("[P0-15] quotes every value so Compose never interpolates it, and skips comments and blank lines", () => {
    const result = render(
      "staging",
      "caddy",
      `# comment\n\nAPP_HOST=staging.example.co.uk\nBASIC_AUTH_USER=moz\nBASIC_AUTH_HASH=${bcrypt}\n`,
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").slice(1)).toEqual([
      "APP_HOST='staging.example.co.uk'",
      "BASIC_AUTH_USER='moz'",
      `BASIC_AUTH_HASH='${bcrypt}'`,
      "",
    ]);
  });

  it("[P0-15] keeps a value with spaces, = and $ exactly", () => {
    const result = render(
      "staging",
      "web",
      "APP_URL=https://staging.example.co.uk\nREDIS_KEY_PREFIX=stg:\nFROM=Moz Rewards <a=b$c@x.uk>",
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("FROM='Moz Rewards <a=b$c@x.uk>'\n");
  });

  it.each([
    ["DATABASE_URL_WORKER=postgres://x", "the web can't be handed the worker role"],
    ["DATABASE_URL_MIGRATIONS=postgres://x", "the owner URL never goes into a file"],
    ["DATABASE_URL=postgres://x", "generated on the host"],
    ["REDIS_URL=rediss://x", "generated on the host"],
    ["NODE_OPTIONS=--require /tmp/x.js", "code injection"],
    ["LD_PRELOAD=/tmp/x.so", "code injection"],
    ["NODE_TLS_REJECT_UNAUTHORIZED=0", "TLS trust"],
    ["PGHOST=10.0.0.1", "a libpq default the database client would read"],
    ["BETTER_AUTH_URL=https://example.test", "a setting the auth library reads by itself"],
    ["PGSSLMODE=disable", "a libpq default the database client would read"],
    ["PGOPTIONS=-c role=x", "a libpq default the database client would read"],
    ["TEST=1", "test mode in a library"],
    ["NODE_EXTRA_CA_CERTS=/tmp/ca", "TLS trust"],
    ["lower=1", "lower-case key"],
    ["1KEY=1", "key starting with a digit"],
    ["KEY", "no ="],
    ["KEY=it's", "single quote in a value"],
    ["KEY=a\r", "carriage return"],
    ["KEY=1\nKEY=2", "duplicate key"],
    ["export KEY=1", "shell syntax"],
  ])("[P0-15] refuses %j for web (%s)", (line) => {
    const result = render(
      "staging",
      "web",
      `APP_URL=https://x.uk\nREDIS_KEY_PREFIX=stg:\n${line}\n`,
    );
    expect(result.status).toBe(EX_INPUT);
    expect(result.stdout).not.toContain(line.split("=")[1] ?? "\u0000");
  });

  it.each([
    ["staging", "caddy", "APP_HOST=x\nBASIC_AUTH_USER=moz\n", "BASIC_AUTH_HASH"],
    ["staging", "cloudflared", "# nothing\n", "TUNNEL_TOKEN"],
    ["production", "umami", "# nothing\n", "APP_SECRET"],
    ["production", "caddy", "APP_HOST=x\nUMAMI_HOST=y\n", "MAINTENANCE"],
    ["staging", "web", "APP_URL=https://x.uk\n", "REDIS_KEY_PREFIX"],
  ])("[P0-15] %s/%s requires %s", (env, role, input, missing) => {
    const result = render(env, role, input);
    expect(result.status).toBe(EX_INPUT);
    expect(result.stderr).toContain(`${missing} is required`);
  });

  it("[P0-15] refuses a plain password as BASIC_AUTH_HASH (Caddy needs the bcrypt hash)", () => {
    const result = render(
      "staging",
      "caddy",
      "APP_HOST=x\nBASIC_AUTH_USER=moz\nBASIC_AUTH_HASH=hunter2\n",
    );
    expect(result.status).toBe(EX_INPUT);
    expect(result.stdout).not.toContain("hunter2");
  });

  const B2 = "B2_KEY_ID=003a1b2c3d4e5f60000000009\nB2_APP_KEY=K003abcdefghijklmnopqrstuvwxyzABCD\n";
  const R2 = `R2_ENDPOINT=${R2_ENDPOINT}\nR2_ACCESS_KEY_ID=${R2_ID}\nR2_SECRET_ACCESS_KEY=${R2_SECRET}\n`;

  it.each(["staging", "production"])(
    "[P0-15] %s/backup takes exactly the B2 key pair (D1)",
    (env) => {
      expect(check("ci", `write-env ${env} backup`).status).toBe(0);
      const result = render(env, "backup", B2);
      expect(result.stderr).toBe("");
      expect(result.stdout.split("\n").slice(1)).toEqual([
        "B2_KEY_ID='003a1b2c3d4e5f60000000009'",
        "B2_APP_KEY='K003abcdefghijklmnopqrstuvwxyzABCD'",
        "",
      ]);
    },
  );

  it.each([
    ["S3_ENDPOINT=https://evil.example\n", "the endpoint is R2_ENDPOINT, checked"],
    ["S3_BUCKET=other\n", "the bucket is fixed on the host"],
    ["R2_BUCKET=other\n", "the bucket is fixed on the host"],
    ["WALG_S3_PREFIX=s3://other\n", "wal-g settings are built on the host"],
    ["PGP_KEY=x\n", "the key is pinned on the host"],
  ])("[P0-15] backup refuses %j (%s)", (line) => {
    for (const keys of [B2, R2]) {
      const result = render("staging", "backup", keys + line);
      expect(result.status).toBe(EX_INPUT);
      expect(result.stderr).toMatch(
        /backup takes only R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY/,
      );
    }
  });

  it.each(["staging", "production"])(
    "[P5-12] %s/backup takes the R2 endpoint and the bucket's key pair (H-102)",
    (env) => {
      const result = render(env, "backup", R2);
      expect(result.stderr).toBe("");
      expect(result.stdout.split("\n").slice(1)).toEqual([
        `R2_ENDPOINT='${R2_ENDPOINT}'`,
        `R2_ACCESS_KEY_ID='${R2_ID}'`,
        `R2_SECRET_ACCESS_KEY='${R2_SECRET}'`,
        "",
      ]);
      const eu = R2.replace(".r2.", ".eu.r2.");
      expect(render(env, "backup", eu).status).toBe(0);
    },
  );

  it.each([
    [R2.replace(R2_ENDPOINT, "https://evil.example"), "R2_ENDPOINT is not an R2 S3 endpoint"],
    [
      R2.replace(R2_ENDPOINT, `${R2_ENDPOINT}.evil.example`),
      "R2_ENDPOINT is not an R2 S3 endpoint",
    ],
    [
      R2.replace(R2_ENDPOINT, `${R2_ENDPOINT}/other-bucket`),
      "R2_ENDPOINT is not an R2 S3 endpoint",
    ],
    [R2.replace("https://", "http://"), "R2_ENDPOINT is not an R2 S3 endpoint"],
    [R2.replace(R2_ID, "not-hex"), "R2_ACCESS_KEY_ID is malformed"],
    [R2.replace(R2_SECRET, R2_SECRET.slice(1)), "R2_SECRET_ACCESS_KEY is malformed"],
    [R2.replace(/^R2_SECRET.*\n/m, ""), "R2_SECRET_ACCESS_KEY is required"],
    [R2.replace(/^R2_ENDPOINT.*\n/m, ""), "R2_ENDPOINT is required"],
    [R2 + B2, "the R2 keys or the B2 pair, not both"],
  ])("[P5-12] backup refuses %j", (input, message) => {
    const result = render("staging", "backup", input);
    expect(result.status).toBe(EX_INPUT);
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toContain(R2_SECRET);
  });

  it.each([
    ["B2_KEY_ID=003a1b2c3d4e5f60000000009\n", "B2_APP_KEY is required"],
    [
      "B2_KEY_ID=has space\nB2_APP_KEY=K003abcdefghijklmnopqrstuvwxyzABCD\n",
      "B2_KEY_ID is malformed",
    ],
    ["B2_KEY_ID=003a1b2c3d4e5f60000000009\nB2_APP_KEY=short\n", "B2_APP_KEY is malformed"],
  ])("[P0-15] backup refuses %j", (input, message) => {
    const result = render("staging", "backup", input);
    expect(result.status).toBe(EX_INPUT);
    expect(result.stderr).toContain(message);
  });

  it("[P0-15] refuses more than 64 KiB", () => {
    const result = render("staging", "cloudflared", `TUNNEL_TOKEN=${"a".repeat(70_000)}\n`);
    expect(result.status).toBe(EX_INPUT);
  });
});

describe("[P0-15] D2: wal-g settings are built on the host from the key pair (and R2's endpoint) alone", () => {
  const ID = "003a1b2c3d4e5f60000000009";
  const KEY = "K003abcdefghijklmnopqrstuvwxyzABCD";

  it.each(["staging", "production"])(
    "[P0-15] %s: fixed endpoint, region, bucket and per-environment prefix; only the key pair varies",
    (env) => {
      const r = run('walg_env "$1" "$2" "$3"', [env, ID, KEY]);
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").slice(1)).toEqual([
        `AWS_ACCESS_KEY_ID='${ID}'`,
        `AWS_SECRET_ACCESS_KEY='${KEY}'`,
        "AWS_ENDPOINT='https://s3.eu-central-003.backblazeb2.com'",
        "AWS_REGION='eu-central-003'",
        "AWS_S3_FORCE_PATH_STYLE='true'",
        `WALG_S3_PREFIX='s3://mozrewards-backups-dfd829/${env}/wal'`,
        "",
      ]);
    },
  );

  it.each([
    ["has space", KEY],
    [ID, "short"],
    [ID, "K003abc'; touch /tmp/x; '"],
  ])("[P0-15] refuses a malformed key pair %j", (id, key) => {
    const r = run('walg_env staging "$1" "$2"', [id, key]);
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain("AWS_SECRET_ACCESS_KEY");
  });

  it("[P0-15] the settings file moz-deploy writes is exactly what moz-walg accepts", () => {
    const walg = readFileSync(path.join(root, "infra", "postgres", "moz-walg"), "utf8");
    for (const written of [
      run('walg_env staging "$1" "$2"', [ID, KEY]).stdout,
      run('walg_env staging "$1" "$2" "$3"', [R2_ID, R2_SECRET, R2_ENDPOINT]).stdout,
    ]) {
      const keys = [...written.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1] ?? "");
      expect(keys).toHaveLength(6);
      for (const key of keys) expect(walg).toContain(`      ${key}) W_`);
    }
  });

  it.each(["staging", "production"])(
    "[P5-12] %s on R2: the endpoint sent, region auto, the environment's own bucket, path style",
    (env) => {
      const r = run('walg_env "$1" "$2" "$3" "$4"', [env, R2_ID, R2_SECRET, R2_ENDPOINT]);
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").slice(1)).toEqual([
        `AWS_ACCESS_KEY_ID='${R2_ID}'`,
        `AWS_SECRET_ACCESS_KEY='${R2_SECRET}'`,
        `AWS_ENDPOINT='${R2_ENDPOINT}'`,
        "AWS_REGION='auto'",
        "AWS_S3_FORCE_PATH_STYLE='true'",
        `WALG_S3_PREFIX='s3://moz-backups-${env}/${env}/wal'`,
        "",
      ]);
    },
  );

  it.each([
    ["https://evil.example", R2_ID, R2_SECRET],
    [R2_ENDPOINT, ID, R2_SECRET],
    [R2_ENDPOINT, R2_ID, KEY],
  ])("[P5-12] R2: refuses endpoint %s or a key pair in another format", (endpoint, id, key) => {
    const r = run('walg_env staging "$1" "$2" "$3"', [id, key, endpoint]);
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain("AWS_SECRET_ACCESS_KEY");
  });

  it("[P0-15] endpoint, region, bucket and pinned key are the same in moz-deploy and moz-backup", () => {
    const backup = readFileSync(path.join(root, "infra", "host", "moz-backup"), "utf8");
    const deploy = readFileSync(path.join(root, "infra", "host", "moz-deploy"), "utf8");
    const value = (src: string, name: string): string =>
      src
        .split("\n")
        .map((l) => l.replace(/^readonly /, ""))
        .find((l) => l.startsWith(`${name}=`))
        ?.slice(name.length + 1) ?? "";
    for (const name of [
      "R2_REGION",
      "R2_BUCKET_PREFIX",
      "R2_ENDPOINT_RE",
      "B2_ENDPOINT",
      "B2_REGION",
      "B2_BUCKET",
    ]) {
      expect(value(deploy, name), name).not.toBe("");
      expect(value(deploy, name), name).toBe(value(backup, name));
    }
    expect(value(deploy, "BACKUP_KEY_FPR")).toBe(value(backup, "PUBKEY_FPR"));
    expect(value(deploy, "BACKUP_PUBKEY")).toBe(value(backup, "PUBKEY"));
    expect(value(deploy, "BACKUP_KEY_FPR")).toMatch(/^[0-9A-F]{40}$/);
  });
});

describe("[P0-15] C1b: only staging's Caddy publishes a port, and only IPv4 TCP 443", () => {
  it.each([
    ["staging", "caddy", "443", "443/tcp -> 0.0.0.0:443"],
    ["staging", "caddy", "none", ""],
    ["staging", "web-1", "443", ""],
    ["staging", "postgres", "443", ""],
    ["staging", "cloudflared", "443", ""],
    ["production", "caddy", "none", ""],
    ["production", "cloudflared", "none", ""],
  ])("[P0-15] %s %s in a release that publishes %s → %j", (env, svc, ports, expected) => {
    const result = run('expected_ports "$1" "$2" "$3"', [env, svc, ports]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(expected);
  });
});

/**
 * C1b item 11: `write-env staging origin-tls` takes the Cloudflare Origin CA certificate and its key on stdin.
 * Fixtures are made with OpenSSL here: CAs named like Cloudflare's two Origin CAs (the issuer the real staging
 * certificate has: O=CloudFlare, Inc., OU=CloudFlare Origin SSL ECC Certificate Authority), and an unrelated CA.
 */
describe(
  "[P0-15] C1b: the staging origin certificate is validated before Caddy gets it",
  { timeout: 60_000 },
  () => {
    const HOST = "staging.example.com";
    let fixtures = "";
    beforeAll(() => {
      const made = spawnSync(
        bash,
        [
          "-c",
          String.raw`set -euo pipefail
export MSYS_NO_PATHCONV=1
d=$(mktemp -d); cd "$d"
cf="/C=US/ST=California/L=San Francisco/O=CloudFlare, Inc."
ca() { openssl req -x509 -new -nodes -newkey "$2" $3 -days 3650 -subj "$4" -keyout "$1.key" -out "$1.crt" 2>/dev/null; }
ca cfecc ec "-pkeyopt ec_paramgen_curve:P-256" "$cf/OU=CloudFlare Origin SSL ECC Certificate Authority"
ca cfrsa rsa:2048 "" "$cf/OU=CloudFlare Origin SSL Certificate Authority/CN=CloudFlare Origin Certificate"
ca other ec "-pkeyopt ec_paramgen_curve:P-256" "/O=Example/OU=CloudFlare Origin SSL Certificate Authority"
# leaf <name> <ca> <days> <host> <keygen args…>
leaf() {
  local name=$1 ca=$2 days=$3 host=$4; shift 4
  openssl genpkey "$@" -out "$name.key" 2>/dev/null
  openssl req -new -key "$name.key" -subj "/O=CloudFlare, Inc./OU=CloudFlare Origin CA/CN=CloudFlare Origin Certificate" -out "$name.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s\n' "$host" > "$name.ext"
  openssl x509 -req -in "$name.csr" -CA "$ca.crt" -CAkey "$ca.key" -CAcreateserial -days "$days" -extfile "$name.ext" -out "$name.crt" 2>/dev/null
  cat "$name.crt" "$name.key" > "$name.pem"
}
ec256="-algorithm EC -pkeyopt ec_paramgen_curve:P-256"
leaf ecc cfecc 100 ${HOST} $ec256
leaf p384 cfecc 100 ${HOST} -algorithm EC -pkeyopt ec_paramgen_curve:P-384
leaf rsa cfrsa 100 ${HOST} -algorithm RSA -pkeyopt rsa_keygen_bits:2048
leaf rsa1024 cfrsa 100 ${HOST} -algorithm RSA -pkeyopt rsa_keygen_bits:1024
leaf p521 cfecc 100 ${HOST} -algorithm EC -pkeyopt ec_paramgen_curve:P-521
leaf ed cfecc 100 ${HOST} -algorithm ED25519
leaf short cfecc 20 ${HOST} $ec256
leaf wronghost cfecc 100 other.example.com $ec256
leaf wrongca other 100 ${HOST} $ec256
cat ecc.crt p384.key > mismatch.pem
openssl pkcs8 -topk8 -in ecc.key -v2 aes-256-cbc -passout pass:secret -out ecc.enc 2>/dev/null
cat ecc.crt ecc.enc > encrypted.pem
openssl pkey -in ecc.key -traditional -out ecc.trad 2>/dev/null
cat ecc.crt ecc.trad > traditional.pem
cat ecc.crt cfecc.crt ecc.key > chain.pem
cat ecc.crt ecc.key ecc.key > twokeys.pem
{ echo "subject=whatever"; cat ecc.pem; } > text.pem
head -n 3 ecc.crt > unterminated.pem
sed 's/$/\r/' ecc.pem > crlf.pem
cat ecc.key ecc.crt > keyfirst.pem
{ cat ecc.crt; echo; cat ecc.key; echo; } > blanks.pem
# Node needs a native path on Windows (Git Bash); cygpath does not exist elsewhere.
if command -v cygpath >/dev/null; then cygpath -m "$d"; else echo "$d"; fi`,
        ],
        { encoding: "utf8" },
      );
      if (made.status !== 0) throw new Error(`fixtures: ${made.stderr}`);
      fixtures = made.stdout.trim();
    }, 120_000);
    // OpenSSL on Windows writes CRLF; the host (Linux) and CI write LF. Only the "crlf" fixture keeps its CRs.
    const pem = (name: string): string => {
      const text = readFileSync(path.join(fixtures, `${name}.pem`), "utf8");
      return name === "crlf" ? text : text.replaceAll("\r\n", "\n");
    };
    afterAll(() => {
      rmSync(fixtures, { recursive: true, force: true });
    });
    const install = (input: string, host = HOST): Run =>
      run(
        `d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; origin_tls_split "$d"; origin_tls_check "$d" "$1"; head -n 1 "$d/origin.crt" "$d/origin.key"`,
        [host],
        input,
      );

    it.each(["ecc", "p384", "rsa", "keyfirst", "blanks"])(
      "[P0-15] accepts a Cloudflare Origin CA certificate with its own key: %s",
      (name) => {
        const result = install(pem(name));
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("-----BEGIN CERTIFICATE-----");
        // Built from parts so the secret scanner doesn't take the PEM header for a key.
        expect(result.stdout).toContain(["-----BEGIN", "PRIVATE", "KEY-----"].join(" "));
      },
    );

    it.each([
      ["rsa1024", "the RSA key is shorter than 2048 bits"],
      ["p521", "the key must be RSA (2048 bits or more) or EC P-256/P-384"],
      ["ed", "the key must be RSA (2048 bits or more) or EC P-256/P-384"],
      ["short", "the certificate expires within 30 days"],
      ["wronghost", "the certificate does not name staging.example.com"],
      ["wrongca", "the certificate is not issued by the Cloudflare Origin CA"],
      ["mismatch", "the key does not match the certificate"],
      ["encrypted", "only one CERTIFICATE and one unencrypted PRIVATE KEY block are accepted"],
      ["traditional", "only one CERTIFICATE and one unencrypted PRIVATE KEY block are accepted"],
      ["chain", "exactly one CERTIFICATE and one PRIVATE KEY block are required"],
      ["twokeys", "exactly one CERTIFICATE and one PRIVATE KEY block are required"],
      ["text", "text outside the PEM blocks"],
      ["unterminated", "unterminated CERTIFICATE block"],
      ["crlf", "carriage return in input"],
    ])("[P0-15] refuses %s: %s", (name, message) => {
      const result = install(pem(name));
      expect(result.status).toBe(EX_INPUT);
      expect(result.stderr).toBe(`moz-deploy: bad input: ${message}\n`);
      // Nothing of the key ever reaches the output.
      expect(result.stdout).toBe("");
    });

    it("[P0-15] refuses empty input, a key alone and a corrupted block", () => {
      expect(install("").status).toBe(EX_INPUT);
      const key = pem("ecc").slice(pem("ecc").indexOf("-----BEGIN PRIVATE KEY-----"));
      expect(install(key).stderr).toMatch(/exactly one CERTIFICATE/);
      const corrupt = pem("ecc").replace(/\n[A-Za-z0-9+/]{10}/, "\n!!!!!!!!!!");
      expect(install(corrupt).stderr).toMatch(/malformed CERTIFICATE block/);
    });

    /**
     * The whole command on a fresh host (the first staging deploy, 15 Nov): no origin.crt/origin.key yet. Host
     * paths point into a temp dir and ownership changes are no-ops (the tests don't run as root); `install -m` is split
     * into `install` + `chmod` because Git for Windows' `install -m` fails on NTFS (plain `chmod` works); no database
     * and no running release, so the expiry isn't recorded and Caddy isn't recreated.
     */
    const writeOriginTls = (input: string): Run =>
      run(
        String.raw`t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
etc_dir() { echo "$t/etc/$1"; }
data_dir() { echo "$t/data/$1"; }
chown() { :; }
install() { local a=() m=; while (($#)); do case $1 in -o | -g) shift 2 ;; -m) m=$2; shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${"$"}{a[@]}" && { [[ -z $m ]] || chmod "$m" "${"$"}{a[-1]}"; }; }
record_origin_cert_expiry() { return 1; }
mkdir -p "$t/etc/staging/secrets" "$t/etc/staging/env"
printf "APP_HOST='%s'\n" "$1" >"$t/etc/staging/env/caddy.env"
cmd_write_origin_tls staging
head -n 1 "$t/etc/staging/caddy-tls/origin.crt"`,
        [HOST],
        input,
      );

    it("[P0-15] write-env staging origin-tls installs the first certificate on a fresh host", () => {
      const result = writeOriginTls(pem("ecc"));
      expect(result.stderr).toMatch(
        /^moz-deploy: wrote staging\/caddy-tls \(valid until \d{4}-\d{2}-\d{2}\)\n/,
      );
      expect(result.stderr).toMatch(/origin certificate expiry not recorded yet/);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("-----BEGIN CERTIFICATE-----\n");
    });

    it("[P0-15] reads the certificate's expiry as epoch seconds (recorded for health.origin_firewall)", () => {
      const result = run('origin_cert_expiry "$1"', [
        path.join(fixtures, "ecc.crt").replaceAll("\\", "/"),
      ]);
      expect(result.status).toBe(0);
      const days = (Number(result.stdout.trim()) * 1000 - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(98);
      expect(days).toBeLessThan(101);
    });
  },
);

// Every case starts Git Bash (two in one case): ~1 s alone, past Vitest's 5 s default under the gate's parallel
// load on Windows (gate 21 Nov), so the block gets the same per-spawn allowance as the other bash blocks here.
describe(
  "[P0-15] C1b review: staging Caddy starts only behind the firewall, and refuses clients without the origin-pull certificate",
  { timeout: 30_000 },
  () => {
    it.each([
      ["staging", "false", 1],
      ["staging", "true", 0],
      ["production", "false", 0],
    ])(
      "[P0-15] require_origin_firewall %s with a check that runs %s → exit %d",
      (env, bin, status) => {
        const result = run('require_origin_firewall "$1" "$2"', [env, bin]);
        expect(result.status).toBe(status);
        if (status) expect(result.stderr).toMatch(/the origin firewall is not in place/);
      },
    );

    it.each([
      ["35", "000", true],
      ["56", "000", true],
      ["56", "", true],
      ["0", "401", false],
      ["22", "421", false],
      ["7", "000", false],
      ["28", "000", false],
      ["60", "000", false],
      ["56", "200", false],
    ])("[P0-15] mtls_probe_ok curl exit %s, HTTP %j → %s", (code, status, ok) => {
      expect(run('mtls_probe_ok "$1" "$2"', [code, status]).status === 0).toBe(ok);
    });

    /**
     * Staging deploy 43735134613 (15 Nov): Caddy has no healthcheck, so `up --wait` returned before it listened and
     * the probe got curl exit 7. The probe waits while nothing listens (exit 7, up to MTLS_WAIT_SECONDS); any other
     * answer is final. curl prints the code it is given in turn ($CODES), ip and sleep are faked.
     */
    const probe = (codes: string, wait = "5") =>
      run(
        String.raw`t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
etc_dir() { echo "$t"; }
mkdir -p "$t/env"; printf "APP_HOST='staging.example.com'\n" >"$t/env/caddy.env"
ip() { echo "1.1.1.1 via 10.0.0.1 dev eth0 src 203.0.113.9 uid 0"; }
sleep() { :; }
# curl runs in $(…): count the calls in a file.
echo 0 >"$t/n"
IFS=, read -ra codes <<<"$1"
curl() { local n; n=$(($(<"$t/n") + 1)); echo "$n" >"$t/n"; printf 000; return "${"$"}{codes[n - 1]}"; }
MTLS_WAIT_SECONDS=$2
check_origin_mtls staging
echo "tries=$(<"$t/n")"`,
        [codes, wait],
      );

    it("[P0-15] check_origin_mtls waits while Caddy is not listening yet (curl exit 7), then checks the refusal", () => {
      const result = probe("7,7,56");
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("tries=3\n");
      expect(result.stderr).toMatch(
        /origin mTLS checked: refused without Cloudflare's client certificate \(curl exit 56\)/,
      );
    });

    it("[P0-15] check_origin_mtls fails at once on any answer but a TLS refusal, and when Caddy never listens", () => {
      const answered = probe("0,56");
      expect(answered.status).toBe(1);
      expect(answered.stderr).toMatch(
        /Caddy answered a client without Cloudflare's certificate \(curl exit 0/,
      );
      const never = probe("7,7,7,7,7,7,7", "3");
      expect(never.status).toBe(1);
      expect(never.stderr).toMatch(
        /Caddy did not accept connections on 203\.0\.113\.9:443 within 3 s/,
      );
    });
  },
);

describe("[P0-15] weekly staging demo reset (C-38)", () => {
  const systemd = (name: string): string =>
    readFileSync(path.join(root, "infra", "host", "files", "systemd", name), "utf8");
  // Behaviour of init-env and seed-reset: scripts/moz-deploy-release.test.ts.
  it("[P0-15] the timer runs moz-deploy seed-reset staging on Mondays 04:30 London time, hardened like the backup units", () => {
    const service = systemd("moz-seed-reset.service");
    expect(service).toMatch(/^ExecStart=\/usr\/local\/sbin\/moz-deploy seed-reset staging$/m);
    for (const line of [
      "Type=oneshot",
      "UMask=0077",
      "PrivateTmp=yes",
      "ProtectSystem=strict",
      "ReadWritePaths=/var/lib/moz /run/lock",
      "NoNewPrivileges=yes",
    ]) {
      expect(service).toContain(`\n${line}\n`);
    }
    const timer = systemd("moz-seed-reset.timer");
    expect(timer).toMatch(/^OnCalendar=Mon \*-\*-\* 04:30:00 Europe\/London$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    expect(timer).toMatch(/^WantedBy=timers.target$/m);
    const harden = readFileSync(path.join(root, "infra", "host", "harden.sh"), "utf8");
    expect(harden).toContain("moz-seed-reset.service moz-seed-reset.timer");
  });
});

describe("[P2-16] moz-deploy load-test-ip (step N, design check 7 Dec)", () => {
  it("[P2-16] admin only, staging only, one dashed public IPv4, off or prune", () => {
    for (const request of [
      "load-test-ip staging 81-2-69-160",
      "load-test-ip staging off",
      "load-test-ip staging prune",
    ]) {
      const r = check("admin", request);
      expect(r.status, request).toBe(0);
      expect(r.stdout.trim().split("\n")).toEqual(request.split(" "));
      expect(check("ci", request).status, request).toBe(EX_USAGE);
    }
    for (const bad of [
      "load-test-ip production 81-2-69-160",
      "load-test-ip production off",
      "load-test-ip staging",
      "load-test-ip staging 81-2-69-160 off",
      "load-test-ip staging 81-2-69",
      "load-test-ip staging 081-2-69-160",
      "load-test-ip staging 81-2-69-256",
      "load-test-ip staging 10-1-2-3",
      "load-test-ip staging 192-168-1-20",
      "load-test-ip staging 100-64-0-1",
      "load-test-ip staging 127-0-0-1",
      "load-test-ip staging 203-0-113-9",
      "load-test-ip staging 255-255-255-255",
      "load-test-ip staging on",
    ])
      expect(check("admin", bad).status, bad).toBe(EX_USAGE);
  });

  it("[P2-16] public_ipv4 agrees with the app's isPublicIpv4 on every range edge", async () => {
    const { isPublicIpv4 } = await import("../src/server/security/load-test-ip");
    const samples = [
      "0.0.0.0",
      "0.255.255.255",
      "1.0.0.0",
      "9.255.255.255",
      "10.0.0.0",
      "10.255.255.255",
      "11.0.0.0",
      "100.63.255.255",
      "100.64.0.0",
      "100.127.255.255",
      "100.128.0.0",
      "126.255.255.255",
      "127.0.0.1",
      "128.0.0.0",
      "169.253.255.255",
      "169.254.0.0",
      "169.255.0.0",
      "172.15.255.255",
      "172.16.0.0",
      "172.31.255.255",
      "172.32.0.0",
      "192.0.0.255",
      "192.0.1.0",
      "192.0.2.1",
      "192.88.99.1",
      "192.167.255.255",
      "192.168.0.0",
      "192.169.0.0",
      "198.17.255.255",
      "198.18.0.0",
      "198.19.255.255",
      "198.20.0.0",
      "198.51.100.1",
      "203.0.113.1",
      "203.0.114.0",
      "223.255.255.255",
      "224.0.0.0",
      "239.255.255.255",
      "240.0.0.0",
      "255.255.255.255",
      "81.2.69.160",
      "01.2.3.4",
      "1.2.3",
      "1.2.3.4.5",
      "256.1.1.1",
    ];
    const out = run('for ip in "$@"; do public_ipv4 "$ip" && echo 1 || echo 0; done', samples);
    expect(out.stdout.trim().split("\n")).toEqual(
      samples.map((ip) => (isPublicIpv4(ip) ? "1" : "0")),
    );
  });

  it("[P2-16] write-env (the CI path) can never set LOAD_TEST_IP or LOAD_TEST_UNTIL", () => {
    for (const key of ["LOAD_TEST_IP", "LOAD_TEST_UNTIL"]) {
      const r = render("staging", "web", `APP_URL=https://x\nREDIS_KEY_PREFIX=stg:\n${key}=v\n`);
      expect(r.status, key).toBe(EX_INPUT);
      expect(r.stderr).toMatch(new RegExp(`${key} is set by the host`));
    }
  });

  it("[P5-12] write-env can never set the synthetic checks' basic-auth login or its hash (made on the host)", () => {
    const hash = `$2a$14$${"a".repeat(53)}`;
    for (const key of ["SYNTHETIC_AUTH_HASH", "SYNTHETIC_BASIC_AUTH"]) {
      const caddy = render(
        "staging",
        "caddy",
        `APP_HOST=x\nBASIC_AUTH_USER=moz\nBASIC_AUTH_HASH=${hash}\n${key}=v\n`,
      );
      expect(caddy.status, key).toBe(EX_INPUT);
      expect(caddy.stderr).toMatch(new RegExp(`${key} is set by the host`));
      const worker = render(
        "staging",
        "worker",
        `APP_URL=https://x\nREDIS_KEY_PREFIX=s:\n${key}=v\n`,
      );
      expect(worker.status, key).toBe(EX_INPUT);
    }
  });

  it("[P5-12] the synthetic timer runs moz-deploy synthetic <env> every 10 min, hardened, installed by harden.sh", () => {
    const unit = (name: string): string =>
      readFileSync(path.join(root, "infra", "host", "files", "systemd", name), "utf8");
    const service = unit("moz-synthetic@.service");
    expect(service).toMatch(/^ExecStart=\/usr\/local\/sbin\/moz-deploy synthetic %i$/m);
    for (const line of [
      "Type=oneshot",
      "UMask=0077",
      "PrivateTmp=yes",
      "ProtectSystem=strict",
      "NoNewPrivileges=yes",
    ])
      expect(service).toContain(`\n${line}\n`);
    const timer = unit("moz-synthetic@.timer");
    expect(timer).toMatch(/^OnCalendar=\*:0\/10$/m);
    expect(timer).toMatch(/^WantedBy=timers.target$/m);
    const harden = readFileSync(path.join(root, "infra", "host", "harden.sh"), "utf8");
    expect(harden).toContain("moz-synthetic@.service moz-synthetic@.timer");
  });

  it("[P5-07] write-env can never set APP_ENV (baked into the image; an env_file would beat the image ENV)", () => {
    for (const env of ["staging", "production"]) {
      for (const role of ["web", "worker"]) {
        const r = render(env, role, `APP_URL=https://x\nREDIS_KEY_PREFIX=p:\nAPP_ENV=${env}\n`);
        expect(r.status, `${env}/${role}`).toBe(EX_INPUT);
        expect(r.stderr).toMatch(/APP_ENV is set by the host/);
      }
    }
  });

  it("[P2-16] the prune timer runs every 15 min and at boot, hardened, installed and enabled by harden.sh", () => {
    const unit = (name: string): string =>
      readFileSync(path.join(root, "infra", "host", "files", "systemd", name), "utf8");
    const service = unit("moz-load-test-prune.service");
    expect(service).toMatch(
      /^ExecStart=\/usr\/local\/sbin\/moz-deploy load-test-ip staging prune$/m,
    );
    for (const line of [
      "Type=oneshot",
      "UMask=0077",
      "ProtectSystem=strict",
      "NoNewPrivileges=yes",
    ])
      expect(service).toContain(`\n${line}\n`);
    const timer = unit("moz-load-test-prune.timer");
    expect(timer).toMatch(/^OnCalendar=\*:0\/15$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    const harden = readFileSync(path.join(root, "infra", "host", "harden.sh"), "utf8");
    expect(harden).toContain("moz-load-test-prune.service moz-load-test-prune.timer");
    expect(harden).toMatch(/^ensure_service moz-load-test-prune\.timer$/m);
  });
});

describe("[P5-12] write-env: the small roles take only their own names (C-231, fu-A-p512host E)", () => {
  const bcrypt = "$2a$14$" + "a".repeat(53);
  const names = (role: string): string[] =>
    run('role_keys "$1"', [role]).stdout.trim().split(" ").filter(Boolean).sort();

  it.each([
    ["caddy", `APP_HOST=x\nBASIC_AUTH_USER=moz\nBASIC_AUTH_HASH=${bcrypt}\n`],
    ["cloudflared", "TUNNEL_TOKEN=t\n"],
    ["umami", "APP_SECRET=s\n"],
  ])("[P5-12] %s refuses any other name", (role, body) => {
    expect(render("staging", role, body).status).toBe(0);
    const r = render("staging", role, `${body}OTHER=hidden-value\n`);
    expect(r.status).toBe(EX_INPUT);
    expect(r.stderr).toContain(`${role} does not take OTHER`);
    expect(r.stderr).not.toContain("hidden-value");
  });

  it("[P5-12] web and worker keep the refusal list: a release's new setting never waits for harden.sh", () => {
    for (const role of ["web", "worker"]) {
      expect(run('role_keys "$1"', [role]).status).toBe(0);
      expect(names(role)).toEqual([]);
      const r = render("staging", role, "APP_URL=u\nREDIS_KEY_PREFIX=stg:\nA_LATER_SETTING=1\n");
      expect(r.status).toBe(0);
    }
  });

  it("[P5-12] the lists are exactly what deploy-env.mjs can send for these roles", () => {
    const config = parseConfig(
      ["APP_HOST=a", "BASIC_AUTH_USER=b", "UMAMI_HOST=c", "MAINTENANCE=off", "APP_URL=d"].join(
        "\n",
      ),
    );
    const secrets = { BASIC_AUTH_HASH: "x", TUNNEL_TOKEN: "x", APP_SECRET: "x" };
    const envs = ["staging", "production"] as const;
    for (const role of ["caddy", "cloudflared", "umami"]) {
      const sent = new Set<string>();
      for (const env of envs)
        if (ROLES[env].includes(role))
          for (const line of buildEnv(env, role, config, secrets).trim().split("\n"))
            sent.add(line.split("=")[0] ?? "");
      expect(names(role), role).toEqual([...sent].sort());
    }
  });
});

// Real files, modes and mtimes: needs a POSIX file system (runs in CI and on macOS).
describe.skipIf(process.platform === "win32")(
  "[P5-12] write-env on a host directory (fu-A-p512host C, D)",
  { timeout: 60_000 },
  () => {
    const OTHER = "https://fedcba9876543210fedcba9876543210.r2.cloudflarestorage.com";
    const r2 = (endpoint: string): string =>
      `R2_ENDPOINT=${endpoint}\nR2_ACCESS_KEY_ID=${R2_ID}\nR2_SECRET_ACCESS_KEY=${R2_SECRET}\n`;
    const B2 =
      "B2_KEY_ID=003a1b2c3d4e5f60000000009\nB2_APP_KEY=K003abcdefghijklmnopqrstuvwxyzABCD\n";
    let etc = "";
    beforeEach(() => {
      etc = mkdtempSync(path.join(tmpdir(), "moz-write-env-")).replaceAll("\\", "/");
      for (const d of ["secrets", "env", "walg"])
        mkdirSync(path.join(etc, "staging", d), { recursive: true });
      for (const f of [
        ...["db-app", "db-auth", "db-worker", "redis-queue-web", "redis-queue-worker"],
        ...["redis-cache-web", "redis-cache-worker"],
      ])
        writeFileSync(path.join(etc, "staging", "secrets", f), `pw-${f}`);
    });
    afterEach(() => {
      rmSync(etc, { recursive: true, force: true });
    });
    const file = (name: string): string => path.join(etc, "staging", name);
    const text = (name: string): string => readFileSync(file(name), "utf8");
    const mode = (name: string): number => statSync(file(name)).mode & 0o777;
    /** The real commands; only the host directory and `chown` (needs root) are replaced. */
    const host = (body: string, input = ""): Run =>
      run(`E=$1; etc_dir() { echo "$E/$1"; }; chown() { :; }; ${body}`, [etc], input);
    const backup = (input: string): Run => host("cmd_write_env staging backup", input);
    /** A connector token as Cloudflare makes it: base64 of {a: account, t: tunnel id, s: secret}. */
    const tunnelToken = (id: string, part = "b25l"): string =>
      Buffer.from(JSON.stringify({ a: "f".repeat(32), t: id, s: part })).toString("base64");
    const STAGING_TUNNEL = "11111111-2222-4333-8444-555555555555";
    const PRODUCTION_TUNNEL = "99999999-2222-4333-8444-555555555555";
    const tunnel = (env: string, token: string): Run =>
      host(`cmd_write_env ${env} cloudflared`, `TUNNEL_TOKEN=${token}\n`);

    it("[P5-12] step F: staging's Tunnel token is written 0600; rotating it for the same tunnel passes (R11)", () => {
      for (const secret of ["b25l", "dHdv"]) {
        const token = tunnelToken(STAGING_TUNNEL, secret);
        const r = tunnel("staging", token);
        expect(r.status).toBe(0);
        expect(text("env/cloudflared.env")).toContain(`TUNNEL_TOKEN='${token}'\n`);
        expect(mode("env/cloudflared.env")).toBe(0o600);
        expect(r.stdout + r.stderr).not.toContain(token);
      }
    });

    it("[P5-12] step F: the other environment's tunnel is refused both ways, printing neither token (R11)", () => {
      for (const d of ["secrets", "env"])
        mkdirSync(path.join(etc, "production", d), { recursive: true });
      expect(tunnel("production", tunnelToken(PRODUCTION_TUNNEL)).status).toBe(0);
      expect(tunnel("staging", tunnelToken(STAGING_TUNNEL)).status).toBe(0);
      const before = text("env/cloudflared.env");
      for (const [env, other] of [
        ["staging", PRODUCTION_TUNNEL],
        ["production", STAGING_TUNNEL],
      ] as const) {
        // Another secret for the same tunnel is the same tunnel.
        const token = tunnelToken(other, "bmV3");
        const r = tunnel(env, token);
        expect(r.status).toBe(EX_INPUT);
        expect(r.stderr).toMatch(/belongs to (staging|production)'s tunnel/);
        expect(r.stdout + r.stderr).not.toContain(token);
        expect(r.stdout + r.stderr).not.toContain(other);
      }
      expect(text("env/cloudflared.env")).toBe(before);
    });

    it("[P5-12] step F: anything that isn't a connector token is refused before it is written (R11)", () => {
      for (const bad of [
        "t",
        "%%%",
        Buffer.from("{}").toString("base64"),
        tunnelToken("not-a-uuid"),
      ]) {
        const r = tunnel("staging", bad);
        expect(r.status).toBe(EX_INPUT);
        expect(r.stderr).toMatch(/not a Cloudflare Tunnel token/);
        expect(existsSync(file("env/cloudflared.env"))).toBe(false);
      }
    });

    const OTHER_TUNNEL = "77777777-2222-4333-8444-555555555555";
    const pinTunnel = (id: string): Run => host("cmd_pin_tunnel staging", `${id}\n`);

    it("[P5-12] step F: the first token pins its tunnel (0600); a third tunnel's token is refused, printing nothing", () => {
      expect(tunnel("staging", tunnelToken(STAGING_TUNNEL)).status).toBe(0);
      expect(text("tunnel-id")).toBe(`${STAGING_TUNNEL}\n`);
      expect(mode("tunnel-id")).toBe(0o600);
      const before = text("env/cloudflared.env");
      const token = tunnelToken(OTHER_TUNNEL);
      const r = tunnel("staging", token);
      expect(r.status).toBe(EX_INPUT);
      expect(r.stderr).toContain("pin-tunnel staging");
      for (const v of [token, OTHER_TUNNEL, STAGING_TUNNEL])
        expect(r.stdout + r.stderr).not.toContain(v);
      expect(text("env/cloudflared.env")).toBe(before);
      expect(text("tunnel-id")).toBe(`${STAGING_TUNNEL}\n`);
    });

    it("[P5-12] step F: a host that already has a token pins that tunnel, not what the next write sends", () => {
      writeFileSync(file("env/cloudflared.env"), `TUNNEL_TOKEN='${tunnelToken(STAGING_TUNNEL)}'\n`);
      expect(tunnel("staging", tunnelToken(OTHER_TUNNEL)).status).toBe(EX_INPUT);
      expect(text("tunnel-id")).toBe(`${STAGING_TUNNEL}\n`);
      expect(tunnel("staging", tunnelToken(STAGING_TUNNEL, "bmV3")).status).toBe(0);
    });

    it("[P5-12] step F: an unreadable tunnel pin refuses every token", () => {
      for (const bad of ["", "nonsense\n", `${STAGING_TUNNEL}\n${OTHER_TUNNEL}\n`]) {
        writeFileSync(file("tunnel-id"), bad);
        const r = tunnel("staging", tunnelToken(STAGING_TUNNEL));
        expect(r.status, JSON.stringify(bad)).toBe(EX_INPUT);
        expect(existsSync(file("env/cloudflared.env"))).toBe(false);
      }
    });

    it("[P5-12] step F: pin-tunnel moves to a re-created tunnel; it takes only a tunnel id and keeps the pin otherwise", () => {
      expect(tunnel("staging", tunnelToken(STAGING_TUNNEL)).status).toBe(0);
      expect(pinTunnel(STAGING_TUNNEL).stderr).toMatch(/unchanged/);
      for (const bad of ["", "x", `${OTHER_TUNNEL}/x`, OTHER_TUNNEL.slice(1)]) {
        expect(pinTunnel(bad).status, bad).toBe(EX_INPUT);
        expect(text("tunnel-id")).toBe(`${STAGING_TUNNEL}\n`);
      }
      const moved = pinTunnel(OTHER_TUNNEL);
      expect(moved.status).toBe(0);
      expect(moved.stderr).toMatch(/changed/);
      expect(mode("tunnel-id")).toBe(0o600);
      expect(tunnel("staging", tunnelToken(STAGING_TUNNEL)).status).toBe(EX_INPUT);
      expect(tunnel("staging", tunnelToken(OTHER_TUNNEL)).status).toBe(0);
    });

    const pin = (endpoint: string): Run => host("cmd_pin_backup staging", `${endpoint}\n`);
    const expectNoValue = (r: Run): void => {
      for (const v of ["0123456789abcdef0123", "fedcba9876543210", R2_SECRET])
        expect(r.stdout + r.stderr).not.toContain(v);
    };

    it("[P5-12] C: the first R2 write pins its endpoint (0600); the same endpoint with new keys passes", () => {
      expect(backup(r2(R2_ENDPOINT)).status).toBe(0);
      expect(text("backup-endpoint")).toBe(`${R2_ENDPOINT}\n`);
      expect(mode("backup-endpoint")).toBe(0o600);
      const rotated = backup(r2(R2_ENDPOINT).replace(R2_ID, "c".repeat(32)));
      expect(rotated.status).toBe(0);
      expect(text("env/backup.env")).toContain("c".repeat(32));
      expectNoValue(rotated);
    });

    it("[P5-12] C: another endpoint or a B2 pair is refused once pinned, and neither settings file changes", () => {
      expect(backup(r2(R2_ENDPOINT)).status).toBe(0);
      const before = [text("env/backup.env"), text("walg/walg.env")];
      for (const input of [r2(OTHER), r2(R2_ENDPOINT.replace(".r2.", ".eu.r2.")), B2]) {
        const r = backup(input);
        expect(r.status).toBe(EX_INPUT);
        expect(r.stderr).toContain("pin-backup staging");
        expectNoValue(r);
        expect([text("env/backup.env"), text("walg/walg.env")]).toEqual(before);
        expect(text("backup-endpoint")).toBe(`${R2_ENDPOINT}\n`);
      }
    });

    it("[P5-12] C: a host already on R2 pins what it has, not what the first new write sends", () => {
      writeFileSync(file("env/backup.env"), `# x\nR2_ENDPOINT='${R2_ENDPOINT}'\n`);
      expect(backup(r2(OTHER)).status).toBe(EX_INPUT);
      expect(text("backup-endpoint")).toBe(`${R2_ENDPOINT}\n`);
      expect(text("env/backup.env")).not.toContain(OTHER);
      expect(backup(r2(R2_ENDPOINT)).status).toBe(0);
    });

    it("[P5-12] C: an environment still on B2 is unaffected and gets no pin", () => {
      expect(backup(B2).status).toBe(0);
      expect(backup(B2).status).toBe(0);
      expect(existsSync(file("backup-endpoint"))).toBe(false);
      expect(backup(r2(R2_ENDPOINT)).status).toBe(0);
      expect(existsSync(file("backup-endpoint"))).toBe(true);
    });

    it("[P5-12] C: an unreadable pin refuses every write, never falls back to trusting the caller", () => {
      for (const bad of ["", "nonsense\n", `${R2_ENDPOINT}\n${OTHER}\n`]) {
        writeFileSync(file("backup-endpoint"), bad);
        expect(backup(r2(R2_ENDPOINT)).status, JSON.stringify(bad)).toBe(EX_INPUT);
        expect(existsSync(file("env/backup.env"))).toBe(false);
      }
    });

    it("[P5-12] C: pin-backup after a real move: the new account passes, the old one is refused", () => {
      expect(backup(r2(R2_ENDPOINT)).status).toBe(0);
      const moved = pin(OTHER);
      expect(moved.status).toBe(0);
      expect(moved.stderr).toMatch(/changed/);
      expect(moved.stderr).toMatch(/wal-on staging/);
      expectNoValue(moved);
      expect(mode("backup-endpoint")).toBe(0o600);
      // The old backup.env is still there: it must not win over the new pin.
      expect(backup(r2(R2_ENDPOINT)).status).toBe(EX_INPUT);
      expect(backup(r2(OTHER)).status).toBe(0);
      expect(text("backup-endpoint")).toBe(`${OTHER}\n`);
    });

    it("[P5-12] C: pin-backup compares (unchanged) and works before the first deploy (rebuilt host)", () => {
      const first = pin(R2_ENDPOINT);
      expect(first.status).toBe(0);
      expect(first.stderr).toMatch(/nothing was pinned before/);
      expect(pin(R2_ENDPOINT).stderr).toMatch(/unchanged/);
      expect(backup(r2(OTHER)).status).toBe(EX_INPUT);
    });

    it("[P5-12] C: pin-backup refuses anything that isn't an R2 endpoint and keeps the pin", () => {
      expect(pin(R2_ENDPOINT).status).toBe(0);
      for (const bad of ["", "https://evil.example", `${OTHER}/bucket`, "http://x"]) {
        expect(pin(bad).status, bad).toBe(EX_INPUT);
        expect(text("backup-endpoint")).toBe(`${R2_ENDPOINT}\n`);
      }
    });

    const WORKER = [
      ...["APP_URL=https://staging.example.co.uk", "REDIS_KEY_PREFIX=stg:", "AUTH_SECRET=keep"],
      ...["VAPID_PRIVATE_KEY=v", "VAPID_SUBJECT=v", "S3_BUCKET=v", "S3_SECRET_ACCESS_KEY=v"],
      ...["AUDIT_S3_SECRET_ACCESS_KEY=v", "GOOGLE_CLIENT_SECRET=v", "DEMO_EMAIL_BASE=v"],
      ...["CLOUDFLARE_ANALYTICS_TOKEN=v", "UPTIMEROBOT_READONLY_KEY=v", "A_LATER_SETTING=keep"],
    ].join("\n");
    const keys = (name: string): string[] =>
      [...text(name).matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1] ?? "");
    const picked = (kind: string): string =>
      host(`worker_env_file staging ${kind}`).stdout.trim().replace(`${etc}/staging/env/`, "");

    it("[P5-12] D: write-env worker writes the full file and the two smaller ones, all 0600", () => {
      expect(host("cmd_write_env staging worker", WORKER).status).toBe(0);
      const full = keys("env/worker.env");
      expect(full).toEqual(expect.arrayContaining(["DATABASE_URL_AUTH", "VAPID_PRIVATE_KEY"]));
      expect(keys("env/worker-daemon.env")).toEqual(full.filter((k) => k !== "DATABASE_URL_AUTH"));
      const synthetic = keys("env/synthetic.env");
      expect(full.filter((k) => !synthetic.includes(k)).sort()).toEqual([
        ...["AUDIT_S3_SECRET_ACCESS_KEY", "CLOUDFLARE_ANALYTICS_TOKEN", "DEMO_EMAIL_BASE"],
        ...["GOOGLE_CLIENT_SECRET", "S3_BUCKET", "S3_SECRET_ACCESS_KEY"],
        ...["UPTIMEROBOT_READONLY_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"],
      ]);
      expect(synthetic).toEqual(
        expect.arrayContaining(["DATABASE_URL", "DATABASE_URL_AUTH", "DATABASE_URL_WORKER"]),
      );
      for (const f of ["worker", "worker-daemon", "synthetic"])
        expect(mode(`env/${f}.env`), f).toBe(0o600);
      expect(picked("daemon")).toBe("worker-daemon.env");
      expect(picked("synthetic")).toBe("synthetic.env");
    });

    it("[P5-12] D: a missing or stale smaller file isn't used (an old moz-deploy wrote worker.env since)", () => {
      expect(picked("daemon")).toBe("");
      expect(host("cmd_write_env staging worker", WORKER).status).toBe(0);
      const later = new Date(Date.now() + 60_000);
      utimesSync(file("env/worker.env"), later, later);
      expect(picked("daemon")).toBe("");
      expect(picked("synthetic")).toBe("");
      utimesSync(file("env/worker-daemon.env"), later, later);
      expect(picked("daemon")).toBe("worker-daemon.env");
      rmSync(file("env/worker-daemon.env"));
      expect(picked("daemon")).toBe("");
    });
  },
);
