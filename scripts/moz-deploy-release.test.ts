import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findBash } from "./lib/find-bash";

/**
 * P0-E close review (H1, M1, M2): the release, rollback, seed-reset and init-env paths of `infra/host/moz-deploy`
 * run for real against stubs. Every host effect (compose, docker, migrations, readiness, firewall, mTLS probe,
 * systemctl, install, openssl) is a shell function that appends one line to a call log and fails when FAIL names
 * it, so the tests assert behaviour (what is started on which release, in which order, and what is recorded)
 * instead of the script's source text (ENGINEERING §15).
 */
const helper = path
  .resolve(import.meta.dirname, "..", "infra", "host", "moz-deploy")
  .replaceAll("\\", "/");
const bash = findBash();
// Each test spawns Git Bash: on Windows, under the parallel unit run, that alone can pass 5 s (as in moz-deploy.test.ts).

const SHA = "a".repeat(40);
const PREV = "b".repeat(40);
const OLDER = "c".repeat(40);

// FAIL tokens: `up:<sha>:<service>`, `ready:<service>`, `migrate`, `firewall2` (the in-release check, not the
// first one), `mtls`, `listener` (the Tunnel's listener), `port443` (a host listener left), `ports`, `signin`, `seed`; `loadrun` (not a failure: the load seed's backstop timer is active).
const STUBS = String.raw`
T=$MOZ_T; LOG=$T/calls
has_fail() { [[ " $FAIL " == *" $1 "* ]]; }
data_dir() { echo "$T/data/$1"; }
etc_dir() { echo "$T/etc/$1"; }
write_file() { cat >"$1"; }
compose() {
  local env=$1 sha=$2 last; shift 2
  echo "compose $sha $*" >>"$LOG"
  for last; do :; done
  if [[ $1 == up ]]; then
    # P5-12 step F: the container and its health, whatever its release: a started one is connected unless FAIL says so.
    # A token file that says \`revoked\` never connects, whatever the release (review 24 Dec, finding 1).
    if [[ $last == cloudflared ]] && grep -qs revoked "$T/etc/$env/env/cloudflared.env"; then
      echo unhealthy >"$T/tunnel"; return 1
    fi
    if [[ $last == cloudflared ]]; then if has_fail "up:$sha:$last"; then echo unhealthy >"$T/tunnel"; else echo healthy >"$T/tunnel"; fi; fi
    ! has_fail "up:$sha:$last"; return
  fi
  if [[ $1 == run ]]; then
    [[ -n ${"${SYNTHETIC_BASIC_AUTH:-}"} ]] && echo "auth-env ${"${SYNTHETIC_BASIC_AUTH%%:*}"}:${"${#SYNTHETIC_BASIC_AUTH}"}" >>"$LOG"
    [[ $* == *synthetic-check* ]] && { ! has_fail synthetic; return; }
    [[ $* == *seed.mjs* ]] && { ! has_fail seed; return; }
    [[ $* == *demo-signin-check* ]] && { ! has_fail signin; return; }
  fi
  return 0
}
wait_ready() { echo "ready $2 $3" >>"$LOG"; ! has_fail "ready:$3"; }
worker_stays_up() { echo "stays $2" >>"$LOG"; ! has_fail stays; }
run_migrations() { echo "migrate $2" >>"$LOG"; ! has_fail migrate; }
BOOT=0
run_bootstrap() { BOOT=$((BOOT + 1)); echo bootstrap >>"$LOG"; ! has_fail "bootstrap$BOOT"; }
read_owner_password() { :; }
set_owner_password() { :; }
ensure_pg_image() { :; }
release_infra() { echo "$T/infra"; }
release_dir() { echo "$T/rel/$2"; }
origin_mode() { cat "$T/mode"; }
check_tunnel_listener() { echo "listener $2" >>"$LOG"; ! has_fail listener || die "Caddy's listener did not answer"; }
check_no_host_listener() { echo port443-free >>"$LOG"; ! has_fail port443 || die "something still listens on the host's port 443"; }
cert_warnings() { :; }
record_origin_cert_expiry() { :; }
FW=0
require_origin_firewall() {
  [[ $1 == staging ]] || return 0
  FW=$((FW + 1)); echo "firewall $FW" >>"$LOG"
  if has_fail firewall2 && ((FW == 2)); then die "the origin firewall is not in place"; fi
}
check_origin_mtls() { [[ $1 == staging ]] || return 0; echo mtls >>"$LOG"; ! has_fail mtls || die "Caddy answered"; }
check_published_ports() { echo "ports $2" >>"$LOG"; ! has_fail ports || die "staging caddy publishes something else"; }
docker() {
  echo "docker $*" >>"$LOG"
  # An image without the subcommand answers 64 (P5-12 step H).
  if [[ $* == *"moz-walg cluster-id" ]]; then
    if has_fail cluster-id-once && [[ ! -e $T/asked ]]; then : >"$T/asked"; return 1; fi
    if has_fail cluster-id; then return 1; fi
    cat "$T/cluster-id" 2>/dev/null || return 64; return 0
  fi
  case "$1 $2" in
    "ps -aq") if [[ $* == *service=cloudflared* && -e $T/tunnel ]]; then echo cfd0; fi ;;
    "inspect -f") if [[ $* == *Health* ]]; then cat "$T/tunnel"; fi ;;
    "rm -f") command rm -f "$T/tunnel" ;;
    "image inspect") return 0 ;;
    # P5-12 step D: \`caddy hash-password\` (stdin) gives a bcrypt hash, or nothing when FAIL names hash.
    "run --rm") if [[ $* == *hash-password* ]] && ! has_fail hash; then printf '$2a$14$%s' "$(printf 'a%.0s' {1..53})"; fi ;;
    "image ls") if [[ $3 == moz-postgres ]]; then cat "$T/pg-tags" 2>/dev/null || true
      elif [[ $* == *CreatedAt* ]]; then cat "$T/images-by-date"; else cut -d'|' -f2 "$T/images-by-date"; fi ;;
  esac
}
rm() { echo "rm $*" >>"$LOG"; }
systemctl() {
  echo "systemctl $*" >>"$LOG"
  # \`loadrun\`: the P2-16 load seed's backstop timer is active (a load run is live).
  if [[ $1 == is-active ]]; then has_fail loadrun; return; fi
}
install() { local a; for a; do [[ $a == "$T"/* ]] && mkdir -p "$a"; done; echo "install" >>"$LOG"; }
openssl() { echo "openssl $1" >>"$LOG"; [[ $1 == rand ]] && printf '00'; return 0; }
gen_secret() { echo "gen_secret $(basename "$1")" >>"$LOG"; }
issue_server_cert() { echo "cert $2" >>"$LOG"; }
write_acl() { echo "acl $2" >>"$LOG"; }
pin_backup_key() { echo "pin_backup_key $1" >>"$LOG"; }
chmod() { :; }
SYSTEMD_DIR=$T/systemd
`;

/**
 * P5-12 step F: the three kinds of staging release. `tunnel` is the real compose file (release 2, the Tunnel alone); `both`
 * is release 1, the same with its 443 and ingress network back; `today` is what ran before step F: 443, no Tunnel.
 */
const composeFile = (name: string): string =>
  readFileSync(path.resolve(import.meta.dirname, "..", "infra", "compose", name), "utf8");
const without = (text: string, block: RegExp): string => {
  const out = text.replace(block, "");
  expect(out).not.toBe(text);
  return out;
};
const PORTS = /^    ports:\n      - "0\.0\.0\.0:443:443\/tcp"\n/m;
const release1 = (): string => {
  const text = composeFile("staging.yml")
    .replace(
      /^    networks: \[edge, app\]\n/m,
      '    ports:\n      - "0.0.0.0:443:443/tcp"\n    networks: [ingress, app, edge]\n',
    )
    .replace(/^networks:\n/m, "networks:\n  ingress:\n    driver: bridge\n");
  expect(text).toMatch(PORTS);
  expect(text).toMatch(/^  ingress:$/m);
  return text;
};
const KINDS = {
  today: () => without(release1(), /^  cloudflared:\n(?:    .*\n|\n)+/m),
  both: release1,
  tunnel: () => composeFile("staging.yml"),
};
type Kind = keyof typeof KINDS;

let t = "";
const setKind = (sha: string, kind: Kind): void => {
  const dir = path.join(t, "rel", sha, "infra", "compose");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "compose.yml"), composeFile("compose.yml"));
  writeFileSync(path.join(dir, "production.yml"), composeFile("production.yml"));
  writeFileSync(path.join(dir, "staging.yml"), KINDS[kind]());
};
const setMode = (mode: "open" | "closed"): void => {
  writeFileSync(path.join(t, "mode"), `${mode}\n`);
};
const tokenFile = (): string => path.join(t, "etc", "staging", "env", "cloudflared.env");
const setToken = (token = "x"): void => {
  mkdirSync(path.dirname(tokenFile()), { recursive: true });
  writeFileSync(tokenFile(), `TUNNEL_TOKEN='${token}'\n`);
};
/** cloudflared's container as the last release left it: its health, or none. */
const setTunnel = (health: string | null): void => {
  if (health) writeFileSync(path.join(t, "tunnel"), `${health}\n`);
  else rmSync(path.join(t, "tunnel"), { force: true });
};
const tunnelLeft = (): boolean => existsSync(path.join(t, "tunnel"));
beforeEach(() => {
  t = mkdtempSync(path.join(tmpdir(), "moz-deploy-release-")).replaceAll("\\", "/");
  for (const env of ["staging", "production"]) {
    mkdirSync(path.join(t, "data", env), { recursive: true });
    mkdirSync(path.join(t, "etc", env, "secrets"), { recursive: true });
  }
  mkdirSync(path.join(t, "etc", "staging", "caddy-tls"), { recursive: true });
  for (const f of ["origin.crt", "origin.key"])
    writeFileSync(path.join(t, "etc", "staging", "caddy-tls", f), "stub\n");
  writeFileSync(path.join(t, "images-by-date"), "");
  writeFileSync(path.join(t, "calls"), "");
  // A host as it is before step F: open firewall, no Tunnel token, releases from before the Tunnel.
  for (const sha of [SHA, PREV, OLDER]) setKind(sha, "today");
  setMode("open");
});
afterEach(() => {
  rmSync(t, { recursive: true, force: true });
});

type Result = { status: number | null; stderr: string; calls: string[] };
function run(command: string, fail = ""): Result {
  const result = spawnSync(bash, ["-c", `source "$1"; ${STUBS}\n${command}`, "_", helper], {
    encoding: "utf8",
    env: { ...process.env, MOZ_T: t, FAIL: fail },
  });
  const calls = readFileSync(path.join(t, "calls"), "utf8").trim().split("\n").filter(Boolean);
  return { status: result.status, stderr: result.stderr, calls };
}
const setRelease = (env: string, current: string, previous?: string): void => {
  writeFileSync(path.join(t, "data", env, "release-current"), `${current}\n`);
  if (previous) writeFileSync(path.join(t, "data", env, "release-previous"), `${previous}\n`);
};
const release = (env: string, name: "current" | "previous"): string => {
  try {
    return readFileSync(path.join(t, "data", env, `release-${name}`), "utf8").trim();
  } catch {
    return "";
  }
};
/** A release directory whose Postgres files have this content; returns the tag moz-deploy gives their image. */
const releaseDir = (env: string, sha: string, content: string): string => {
  const infra = path.join(t, "releases", env, sha, "infra");
  mkdirSync(path.join(infra, "postgres"), { recursive: true });
  writeFileSync(path.join(infra, "postgres", "Dockerfile"), content);
  const tag = spawnSync(
    bash,
    ["-c", 'source "$1"; pg_image "$2"', "_", helper, infra.replaceAll("\\", "/")],
    { encoding: "utf8" },
  ).stdout.trim();
  expect(tag).toMatch(/^moz-postgres:[0-9a-f]{16}$/);
  return tag.split(":")[1] ?? "";
};
const ups = (calls: string[], sha: string): string[] =>
  calls.filter((c) => c.startsWith(`compose ${sha} up `)).map((c) => c.split(" ").at(-1) ?? "");
/** Index of the first call matching, or -1. */
const at = (calls: string[], pattern: RegExp): number => calls.findIndex((c) => pattern.test(c));

describe(
  "[P0-15] moz-deploy release: rolling order and failure paths (P0-E review H1, M1)",
  { timeout: 60_000 },
  () => {
    it("[P0-15] a staging release migrates first, then web-1, web-2, worker, firewall, Caddy, mTLS; records it, then the sign-in check and prune", () => {
      setRelease("staging", PREV);
      const r = run(`cmd_release staging ${SHA}`);
      expect(r.stderr).toMatch(/release staging a+: done/);
      expect(r.status).toBe(0);
      expect(ups(r.calls, SHA)).toEqual([
        "redis-cache", // data services: `up ... postgres redis-queue redis-cache`
        "web-1",
        "web-2",
        "worker",
        "caddy",
      ]);
      const migrate = at(r.calls, /^migrate /);
      expect(migrate).toBeGreaterThan(-1);
      expect(migrate).toBeLessThan(at(r.calls, / up .* web-1$/));
      expect(at(r.calls, /^firewall 2$/)).toBeLessThan(at(r.calls, / up .* caddy$/));
      expect(at(r.calls, /^mtls$/)).toBeGreaterThan(at(r.calls, / up .* caddy$/));
      expect(at(r.calls, /demo-signin-check/)).toBeGreaterThan(at(r.calls, /^ports /));
      expect(release("staging", "current")).toBe(SHA);
      expect(release("staging", "previous")).toBe(PREV);
      expect(ups(r.calls, PREV)).toEqual([]);
    });

    it.each([
      ["no WAL folder was chosen", null, null, false],
      ["its Postgres uses the folder", "7588261234567890123", "7588261234567890123", false],
      ["an older image ignores the folder", "7588261234567890123", null, true],
      ["the folder is another cluster's", "7588261234567890123", "7588269999999999999", true],
    ])(
      "[P5-12] after a release, %s: the release stands; a folder out of use alerts (backup:base-failed)",
      (_what, folder, running, alerts) => {
        mkdirSync(path.join(t, "etc", "staging", "backup-lever"), { recursive: true });
        if (folder)
          writeFileSync(
            path.join(t, "etc", "staging", "backup-lever", "wal-folder"),
            `${folder}-20261224T190000Z\n`,
          );
        if (running) writeFileSync(path.join(t, "cluster-id"), `${running}\n`);
        const r = run(`cmd_release staging ${SHA}`);
        expect(r.status).toBe(0);
        expect(release("staging", "current")).toBe(SHA);
        expect(r.calls.some((c) => c.includes("backup:base-failed"))).toBe(alerts);
        expect(r.stderr.includes("sudo moz-backup wal-on staging")).toBe(alerts);
      },
    );

    it.each([
      ["one failed answer is asked again", "cluster-id-once", false],
      ["no answer twice alerts", "cluster-id", true],
    ])("[P5-12] after a release, the WAL folder check: %s", (_what, fail, alerts) => {
      const id = "7588261234567890123";
      mkdirSync(path.join(t, "etc", "staging", "backup-lever"), { recursive: true });
      writeFileSync(path.join(t, "etc", "staging", "backup-lever", "wal-folder"), `${id}-20261224T190000Z\n`); // prettier-ignore
      writeFileSync(path.join(t, "cluster-id"), `${id}\n`);
      const r = run(`WAL_FOLDER_RETRY_SECONDS=0; cmd_release staging ${SHA}`, fail);
      expect(r.status).toBe(0);
      expect(r.calls.filter((c) => c.endsWith("moz-walg cluster-id"))).toHaveLength(2);
      expect(r.calls.some((c) => c.includes("backup:base-failed"))).toBe(alerts);
    });

    it("[P0-15] a failing migration stops before any replica is switched; the previous release stays recorded", () => {
      setRelease("staging", PREV);
      const r = run(`cmd_release staging ${SHA}`, "migrate");
      expect(r.status).not.toBe(0);
      expect(ups(r.calls, SHA).filter((s) => s !== "redis-cache")).toEqual([]);
      expect(release("staging", "current")).toBe(PREV);
    });

    it("[P5-14] the bootstrap that takes the migration's rights back runs after a failed migration too, and the release still fails", () => {
      const order = (calls: string[]) =>
        calls.filter((c) => c === "bootstrap" || c.startsWith("migrate "));
      const r = run(`cmd_release staging ${SHA}`, "migrate");
      expect(r.status).not.toBe(0);
      expect(order(r.calls)).toEqual(["bootstrap", `migrate ${SHA}`, "bootstrap"]);
      expect(r.stderr).toContain("migrations failed");
      // That bootstrap failing as well is said, and doesn't hide the migration's failure.
      const both = run(`cmd_release staging ${SHA}`, "migrate bootstrap2");
      expect(both.status).not.toBe(0);
      expect(both.stderr).toContain("migrations failed");
      expect(both.stderr).toContain("moz-deploy bootstrap-db staging");
      expect(ups(both.calls, SHA)).not.toContain("web-1");
    });

    it("[P0-15] web-2 failing its readiness check puts web-1 and web-2 back on the previous release and records nothing", () => {
      setRelease("staging", PREV, OLDER);
      const r = run(`cmd_release staging ${SHA}`, "ready:web-2");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/release a+ aborted; b+ keeps serving/);
      expect(ups(r.calls, SHA)).toEqual(["redis-cache", "web-1", "web-2"]);
      expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2"]);
      expect(release("staging", "current")).toBe(PREV);
      expect(release("staging", "previous")).toBe(OLDER);
    });

    it("[P0-15] a first release whose web fails has nothing to put back and says so", () => {
      const r = run(`cmd_release staging ${SHA}`, "ready:web-1");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/aborted; nothing keeps serving/);
      expect(release("staging", "current")).toBe("");
    });

    it.each([
      ["the worker's up --wait fails", `up:${SHA}:worker`, ["web-1", "web-2", "worker"]],
      ["the worker keeps restarting (KI-500)", "stays", ["web-1", "web-2", "worker"]],
      ["the in-release firewall check dies", "firewall2", ["web-1", "web-2", "worker"]],
      ["Caddy fails to start", `up:${SHA}:caddy`, ["web-1", "web-2", "worker", "caddy"]],
      ["the mTLS probe dies", "mtls", ["web-1", "web-2", "worker", "caddy"]],
    ])(
      "[P0-15] staging: when %s after web rolled, web and every touched service go back on the previous release",
      (_label, fail, back) => {
        setRelease("staging", PREV, OLDER);
        const r = run(`cmd_release staging ${SHA}`, fail);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/putting web-1 web-2 .* back on b+/);
        expect(ups(r.calls, PREV)).toEqual(back);
        expect(release("staging", "current")).toBe(PREV);
        expect(release("staging", "previous")).toBe(OLDER);
        expect(r.calls.some((c) => c.includes("demo-signin-check"))).toBe(false);
      },
    );

    it("[P0-15] production: Caddy failing after umami puts web, worker, umami and Caddy back; cloudflared never moves", () => {
      setRelease("production", PREV);
      const r = run(`cmd_release production ${SHA}`, `up:${SHA}:caddy`);
      expect(r.status).toBe(1);
      expect(ups(r.calls, SHA)).not.toContain("cloudflared");
      expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2", "worker", "umami", "caddy"]);
      expect(release("production", "current")).toBe(PREV);
      expect(r.calls.some((c) => c.includes("demo-signin-check"))).toBe(false);
    });

    it("[P0-15] production releases run no demo sign-in check", () => {
      setRelease("production", PREV);
      const r = run(`cmd_release production ${SHA}`);
      expect(r.status).toBe(0);
      expect(ups(r.calls, SHA)).toEqual([
        "redis-cache",
        "web-1",
        "web-2",
        "worker",
        "umami",
        "caddy",
        "cloudflared",
      ]);
      expect(r.calls.some((c) => c.includes("demo-signin-check"))).toBe(false);
      expect(r.calls.some((c) => c.includes("seed.mjs"))).toBe(false);
    });

    it("[P0-15] a failed staging sign-in check fails the release", () => {
      setRelease("staging", PREV);
      const r = run(`cmd_release staging ${SHA}`, "signin");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/demo sign-in check failed/);
    });
  },
);

describe("[P0-15] moz-deploy rollback", { timeout: 60_000 }, () => {
  it("[P0-15] rollback moves every service to release-previous and swaps the records", () => {
    setRelease("staging", SHA, PREV);
    const r = run("cmd_rollback staging");
    expect(r.status).toBe(0);
    expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2", "worker", "caddy"]);
    expect(release("staging", "current")).toBe(PREV);
    expect(release("staging", "previous")).toBe(SHA);
  });

  it("[P0-15] a rollback whose worker fails puts web and the worker back on the release that was serving", () => {
    setRelease("staging", SHA, PREV);
    const r = run("cmd_rollback staging", `up:${PREV}:worker`);
    expect(r.status).toBe(1);
    expect(ups(r.calls, SHA)).toEqual(["web-1", "web-2", "worker"]);
    expect(release("staging", "current")).toBe(SHA);
  });

  it("[P5-12] a rollback goes on when the older release's worker keeps restarting, and says so", () => {
    // Undoing it would bring back the release somebody is leaving because it is broken.
    setRelease("staging", SHA, PREV);
    const r = run("cmd_rollback staging", "stays");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/WARNING: the rollback goes on/);
    expect(ups(r.calls, SHA)).toEqual([]);
    expect(release("staging", "current")).toBe(PREV);
  });

  it("[P0-15] rollback without a recorded previous release refuses before touching anything", () => {
    setRelease("staging", SHA);
    const r = run("cmd_rollback staging");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no previous release recorded for staging/);
    expect(r.calls.filter((c) => c.startsWith("compose"))).toEqual([]);
  });
});

describe(
  "[P5-12] moz-deploy: staging moves behind its Tunnel (step F)",
  { timeout: 60_000 },
  () => {
    /** Prints release_ports for a compose file. */
    const ports = (staging: string): Result & { stdout: string } => {
      writeFileSync(path.join(t, "rel", SHA, "infra", "compose", "staging.yml"), staging);
      const r = run(`release_ports staging ${SHA} >"$T/out"`);
      return { ...r, stdout: readFileSync(path.join(t, "out"), "utf8").trim() };
    };
    const untouched = (r: Result): void => {
      expect(r.calls.filter((c) => c.startsWith("compose"))).toEqual([]);
      expect(r.calls.filter((c) => c.startsWith("docker rm"))).toEqual([]);
    };

    it("[P5-12] reads from the release's own files whether it publishes 443 or nothing, and whether it has a Tunnel (R4)", () => {
      for (const [kind, want, has] of [
        ["today", "443", 1],
        ["both", "443", 0],
        ["tunnel", "none", 0],
      ] as const) {
        const r = ports(KINDS[kind]());
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout, kind).toBe(want);
        expect(run(`release_has_tunnel staging ${SHA}`).status, kind).toBe(has);
      }
      expect(run(`release_ports production ${SHA}`).status).toBe(0);
      expect(run(`release_has_tunnel production ${SHA}`).status).toBe(0);
    });

    it.each([
      ["another address", (s: string) => s.replace('"0.0.0.0:443:443/tcp"', '"443:443"')],
      ["UDP", (s: string) => s.replace("443:443/tcp", "443:443/udp")],
      ["a second port", (s: string) => s.replace(PORTS, '$&      - "0.0.0.0:80:80/tcp"\n')],
      [
        "a second port after a comment",
        (s: string) => s.replace(PORTS, '$&      # why\n      - "0.0.0.0:80:80/tcp"\n'),
      ],
      ["the port on another service", (s: string) => s.replace("  caddy:\n", "  proxy:\n")],
      [
        "a second list",
        (s: string) => s.replace("  worker:\n", '  worker:\n    ports: ["5432"]\n'),
      ],
      [
        "a list in one line",
        (s: string) => s.replace(PORTS, '    ports: ["0.0.0.0:443:443/tcp"]\n'),
      ],
      ["a quoted key", (s: string) => s.replace("  worker:\n", '  worker:\n    "ports": ["1"]\n')],
    ])("[P5-12] any other published set is refused: %s (R4)", (_label, change) => {
      const text = change(KINDS.both());
      expect(text).not.toBe(KINDS.both());
      const r = ports(text);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/publishes other ports/);
    });

    // The whole matrix (R3, R4): what may follow what, in each firewall mode, by release and by rollback.
    const allowed: [Kind, Kind, "open" | "closed", RegExp | null][] = [
      ["today", "today", "open", null],
      ["today", "both", "open", null],
      ["both", "both", "open", null],
      ["both", "today", "open", null],
      ["both", "both", "closed", null],
      ["both", "tunnel", "closed", null],
      ["tunnel", "tunnel", "closed", null],
      ["tunnel", "both", "closed", null],
      ["both", "today", "closed", /has no Tunnel and the origin firewall is closed/],
      ["tunnel", "today", "closed", /has no Tunnel and the origin firewall is closed/],
      ["both", "tunnel", "open", /publishes no 443: move staging's hostname/],
      ["today", "tunnel", "open", /publishes no 443: move staging's hostname/],
      ["today", "tunnel", "closed", /Tunnel is not connected/],
    ];
    for (const how of ["release", "rollback"] as const)
      it.each(allowed)(
        `[P5-12] ${how}: from %s to %s with the firewall %s`,
        (from, to, mode, refused) => {
          setRelease("staging", PREV, SHA);
          setKind(PREV, from);
          setKind(SHA, to);
          setMode(mode);
          setToken();
          setTunnel(from === "today" ? null : "healthy");
          const r = run(how === "release" ? `cmd_release staging ${SHA}` : "cmd_rollback staging");
          if (refused) {
            expect(r.status).toBe(1);
            expect(r.stderr).toMatch(refused);
            untouched(r);
            expect(release("staging", "current")).toBe(PREV);
            return;
          }
          expect(r.status, r.stderr).toBe(0);
          expect(release("staging", "current")).toBe(SHA);
          const edge = ups(r.calls, SHA).slice(how === "release" ? 1 : 0);
          expect(edge).toEqual([
            ...["web-1", "web-2", "worker"],
            ...(to === "today" ? [] : ["cloudflared"]),
            "caddy",
          ]);
          expect(r.calls.includes("mtls")).toBe(to !== "tunnel");
          expect(r.calls.includes("port443-free")).toBe(to === "tunnel");
          expect(r.calls.includes(`listener ${SHA}`)).toBe(to !== "today");
          // An orphan from the release before is removed, and only once Caddy is back on 443.
          expect(tunnelLeft()).toBe(to !== "today");
          if (from === "both" && to === "today")
            expect(at(r.calls, /^docker rm -f cfd0$/)).toBeGreaterThan(at(r.calls, /^mtls$/));
          else expect(at(r.calls, /^docker rm /)).toBe(-1);
          // R16: the published ports are checked before the release is recorded (the sign-in check comes after that).
          expect(at(r.calls, /^ports /)).toBeGreaterThan(at(r.calls, / up .* caddy$/));
        },
      );

    it("[P5-12] a release with the Tunnel and no token on the host fails before anything changes (R11)", () => {
      setRelease("staging", PREV);
      setKind(SHA, "both");
      const r = run(`cmd_release staging ${SHA}`);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/set CLOUDFLARE_TUNNEL_TOKEN_STAGING/);
      untouched(r);
      expect(release("staging", "current")).toBe(PREV);
    });

    it("[P5-12] a Tunnel that never connects stops the first Tunnel release before Caddy, and its container goes (R5, R8)", () => {
      setRelease("staging", PREV, OLDER);
      setKind(SHA, "both");
      setToken();
      const r = run(`cmd_release staging ${SHA}`, `up:${SHA}:cloudflared`);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Tunnel did not connect/);
      expect(ups(r.calls, SHA)).not.toContain("caddy");
      expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2", "worker"]);
      expect(tunnelLeft()).toBe(false);
      expect(release("staging", "current")).toBe(PREV);
      expect(release("staging", "previous")).toBe(OLDER);
    });

    it.each([
      ["the mTLS probe", "both", "mtls"],
      ["the Tunnel's listener", "both", "listener"],
      ["the published ports (R16)", "both", "ports"],
      ["the host's 443", "tunnel", "port443"],
    ] as const)(
      "[P5-12] a failed check of %s puts the Tunnel and Caddy back too, and records nothing",
      (_label, kind, fail) => {
        setRelease("staging", PREV, OLDER);
        setKind(PREV, "both");
        setKind(SHA, kind);
        setMode(kind === "tunnel" ? "closed" : "open");
        setToken();
        setTunnel("healthy");
        const r = run(`cmd_release staging ${SHA}`, fail);
        expect(r.status).toBe(1);
        expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2", "worker", "cloudflared", "caddy"]);
        expect(tunnelLeft()).toBe(true);
        expect(release("staging", "current")).toBe(PREV);
        expect(release("staging", "previous")).toBe(OLDER);
      },
    );

    it("[P5-12] a new token that doesn't connect is taken back with the release: the last one that did serves again", () => {
      setKind(PREV, "both");
      setKind(SHA, "both");
      setToken("good");
      setRelease("staging", OLDER);
      expect(run(`cmd_release staging ${PREV}`).status).toBe(0);
      // CI writes the new token before the release (write-env), so the host's file is already the bad one.
      setToken("revoked");
      const r = run(`cmd_release staging ${SHA}`);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Tunnel did not connect/);
      expect(r.stderr).toMatch(/put back .*last Tunnel token that connected/);
      expect(r.stderr).not.toContain("good");
      expect(readFileSync(tokenFile(), "utf8")).toBe("TUNNEL_TOKEN='good'\n");
      expect(readFileSync(path.join(t, "tunnel"), "utf8")).toBe("healthy\n");
      expect(release("staging", "current")).toBe(PREV);
    });

    it("[P5-12] only a release that passed every check makes its token the one to go back to", () => {
      setKind(PREV, "both");
      setKind(SHA, "both");
      setToken("good");
      setRelease("staging", OLDER);
      expect(run(`cmd_release staging ${PREV}`).status).toBe(0);
      setToken("connects-but-listener-fails");
      expect(run(`cmd_release staging ${SHA}`, "listener").status).toBe(1);
      expect(readFileSync(tokenFile(), "utf8")).toBe("TUNNEL_TOKEN='good'\n");
      setToken("rotated");
      expect(run(`cmd_release staging ${SHA}`).status).toBe(0);
      expect(readFileSync(tokenFile(), "utf8")).toBe("TUNNEL_TOKEN='rotated'\n");
      setToken("revoked");
      expect(run(`cmd_release staging ${OLDER}`).status).toBe(0); // no Tunnel in it: the token isn't asked
      setKind(OLDER, "both");
      expect(run(`cmd_release staging ${OLDER}`).status).toBe(1);
      expect(readFileSync(tokenFile(), "utf8")).toBe("TUNNEL_TOKEN='rotated'\n");
    });

    it("[P5-12] the published ports are never called checked when the containers can't be listed (R16)", () => {
      const real = `eval "$("$BASH" -c 'source "$1"; declare -f check_published_ports' _ "$1")"`;
      for (const broken of ["compose() { return 1; }", "compose() { :; }"]) {
        const r = run(`${real}; ${broken}; check_published_ports staging ${SHA}`);
        expect(r.status, broken).toBe(1);
        expect(r.stderr).toMatch(/could not list staging's containers/);
        expect(r.stderr).not.toMatch(/ports checked/);
      }
    });

    it("[P5-12] a failed rollback to a release from before the Tunnel brings the Tunnel back", () => {
      setRelease("staging", PREV, SHA);
      setKind(PREV, "both");
      setToken();
      setTunnel("healthy");
      const r = run("cmd_rollback staging", "ports");
      expect(r.status).toBe(1);
      expect(ups(r.calls, PREV)).toEqual(["web-1", "web-2", "worker", "caddy", "cloudflared"]);
      expect(tunnelLeft()).toBe(true);
      expect(release("staging", "current")).toBe(PREV);
    });

    it("[P5-12] 443 is only given up for a connected Tunnel; without 443 a broken one doesn't stop its own repair (R3)", () => {
      setRelease("staging", PREV);
      setKind(SHA, "tunnel");
      setMode("closed");
      setToken();
      for (const health of ["unhealthy", "starting", null]) {
        setKind(PREV, "both");
        setTunnel(health);
        writeFileSync(path.join(t, "calls"), "");
        const r = run(`cmd_release staging ${SHA}`);
        expect(r.status, String(health)).toBe(1);
        expect(r.stderr).toMatch(/Tunnel is not connected: 443 stays/);
        untouched(r);
      }
      setKind(PREV, "tunnel");
      setTunnel("unhealthy");
      expect(run(`cmd_release staging ${SHA}`).status).toBe(0);
    });

    it("[P5-12] a rebuilt host's first release may be the Tunnel alone: `up --wait` decides (RUNBOOK §14)", () => {
      setKind(SHA, "tunnel");
      setMode("closed");
      setToken();
      const r = run(`cmd_release staging ${SHA}`);
      expect(r.status, r.stderr).toBe(0);
      expect(ups(r.calls, SHA).slice(1)).toEqual([
        "web-1",
        "web-2",
        "worker",
        "cloudflared",
        "caddy",
      ]);
    });

    it("[P5-12] a release that publishes 443 needs the origin certificate; one that doesn't runs without (R18)", () => {
      rmSync(path.join(t, "etc", "staging", "caddy-tls", "origin.key"));
      rmSync(path.join(t, "etc", "staging", "caddy-tls", "origin.crt"));
      setRelease("staging", PREV);
      const r = run(`cmd_release staging ${SHA}`);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/no origin certificate/);
      untouched(r);
      setKind(PREV, "tunnel");
      setKind(SHA, "tunnel");
      setMode("closed");
      setToken();
      expect(run(`cmd_release staging ${SHA}`).status).toBe(0);
    });

    it("[P5-12] production never asks for the firewall's mode, and its wrong ports are taken back too (R16)", () => {
      rmSync(path.join(t, "mode"));
      setRelease("production", PREV, OLDER);
      const r = run(`cmd_release production ${SHA}`, "ports");
      expect(r.status).toBe(1);
      expect(ups(r.calls, PREV)).toEqual([
        ...["web-1", "web-2", "worker", "umami", "caddy", "cloudflared"],
      ]);
      expect(release("production", "current")).toBe(PREV);
      expect(run("cmd_rollback production").status).toBe(0);
    });

    it("[P5-12] an unknown answer from the host firewall refuses, and its mode is read from the script itself", () => {
      const mode = (body: string): Result & { out: string } => {
        const bin = path.join(t, "fw");
        writeFileSync(bin, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
        const result = spawnSync(
          bash,
          ["-c", 'source "$1"; ORIGIN_FIREWALL=$2; origin_mode', "_", helper, bin],
          { encoding: "utf8" },
        );
        return {
          status: result.status,
          stderr: result.stderr,
          calls: [],
          out: result.stdout.trim(),
        };
      };
      expect(mode("[[ $1 == mode ]] && echo closed").out).toBe("closed");
      expect(mode("[[ $1 == mode ]] && echo open").out).toBe("open");
      for (const body of ["exit 64", "echo ajar", "exit 0"]) {
        expect(mode(body).status).toBe(1);
        expect(mode(body).stderr).toMatch(/doesn't say its mode: run harden\.sh/);
      }
    });
  },
);

describe("[P0-15] moz-deploy prune", { timeout: 60_000 }, () => {
  it("[P0-15] keeps current, previous and the newest three images; removes the rest with their release dirs, then unused Postgres images", () => {
    const tags = ["1", "2", "3", "4", "5", "6"].map((n) => n.repeat(40));
    const [t1, t2, t3, t4, t5, t6] = tags as [string, string, string, string, string, string];
    // Newest first by date: t6 … t1. Current = t1 (oldest), previous = t2.
    writeFileSync(
      path.join(t, "images-by-date"),
      tags.map((tag, i) => `2026-11-1${i} 10:00:00|${tag}`).join("\n") + "\n",
    );
    setRelease("staging", t1, t2);
    const usedPg = releaseDir("staging", t1, "FROM a");
    const unusedPg = "0123456789abcdef";
    writeFileSync(path.join(t, "pg-tags"), `${usedPg}\n${unusedPg}\n`);
    const r = run(
      'echo "releases $RELEASES" >>"$LOG"; RELEASES=$T/releases; prune staging; echo "rc $?" >>"$LOG"',
    );
    expect(r.status).toBe(0);
    expect(r.calls).toContain("rc 0");
    expect(r.calls).toContain("releases /var/lib/moz/releases");
    const isPg = (c: string): boolean => c.startsWith("docker image rm moz-postgres:");
    // The release's own prune also clears the Postgres images nothing uses (fu-A-p512host F).
    expect(r.calls.filter(isPg)).toEqual([`docker image rm moz-postgres:${unusedPg}`]);
    const removed = r.calls
      .filter((c) => c.startsWith("docker image rm ") && !isPg(c))
      .map((c) => c.split(":").at(-1));
    expect(removed).toEqual([t3]);
    expect(r.calls).toContain(`rm -rf ${t}/releases/staging/${t3}`);
    for (const kept of [t1, t2, t4, t5, t6]) expect(removed).not.toContain(kept);
  });
});

describe(
  "[P5-12] moz-deploy prunes unused Postgres images (P0-E LOW, fu-A-p512host F)",
  { timeout: 60_000 },
  () => {
    const OLD = "0123456789abcdef";
    const OLD2 = "fedcba9876543210";
    /** `tags` on the host, `named` = the image each container was started from; FAIL: `ps`, `inspect`, `ls`, `rm`. */
    const prune = (tags: string[], named: string[] = [], fail = ""): Result => {
      writeFileSync(path.join(t, "calls"), "");
      writeFileSync(path.join(t, "pg-tags"), tags.map((x) => `${x}\n`).join(""));
      writeFileSync(path.join(t, "named"), named.map((x) => `${x}\n`).join(""));
      return run(
        String.raw`RELEASES=$T/releases
        docker() {
          echo "docker $*" >>"$LOG"
          case "$1 $2" in
            "ps -aq") ! has_fail ps && command sed 's/.*/c&/' "$T/named" ;;
            "inspect -f") ! has_fail inspect && cat "$T/named" ;;
            "image ls") ! has_fail ls && cat "$T/pg-tags" ;;
            "image rm") ! has_fail rm ;;
          esac
        }
        prune_pg_images; echo "rc $?" >>"$LOG"`,
        fail,
      );
    };
    const removed = (r: Result): string[] =>
      r.calls.filter((c) => c.startsWith("docker image rm ")).map((c) => c.split(":").at(-1) ?? "");

    it("[P5-12] removes only tags no release directory of either environment needs", () => {
      const staging = releaseDir("staging", SHA, "FROM a");
      const production = releaseDir("production", PREV, "FROM b");
      const r = prune([staging, OLD, production, "walg-test", "<none>"]);
      expect(removed(r)).toEqual([OLD]);
      expect(r.calls).toContain("rc 0");
      expect(r.stderr).toContain(`pruned moz-postgres:${OLD}`);
    });

    it("[P5-12] keeps every tag a container names, also when two tags share one image", () => {
      const current = releaseDir("staging", SHA, "FROM a");
      // OLD and OLD2 are one image; the container (Postgres not recreated since) was started from OLD.
      const r = prune([current, OLD, OLD2], [`moz-postgres:${OLD}`, "caddy:2"]);
      expect(removed(r)).toEqual([OLD2]);
      expect(r.calls.join("\n")).not.toMatch(/image rm .*(-f|--force)/);
    });

    it("[P5-12] ignores a half-made .tmp directory, and skips everything when a release can't be hashed", () => {
      releaseDir("staging", SHA, "FROM a");
      mkdirSync(path.join(t, "releases", "staging", ".tmp.abc123"), { recursive: true });
      expect(removed(prune([OLD]))).toEqual([OLD]);
      mkdirSync(path.join(t, "releases", "production", PREV, "infra"), { recursive: true });
      const r = prune([OLD]);
      expect(removed(r)).toEqual([]);
      expect(r.calls).toContain("rc 0");
      expect(r.stderr).toMatch(/not pruned: a release directory could not be read/);
    });

    it("[P5-12] no release directory at all, or no answer from Docker: nothing is removed, the release goes on", () => {
      expect(removed(prune([OLD]))).toEqual([]);
      releaseDir("staging", SHA, "FROM a");
      for (const fail of ["ps", "inspect", "ls"]) {
        const r = prune([OLD], ["caddy:2"], fail);
        expect(removed(r), fail).toEqual([]);
        expect(r.calls, fail).toContain("rc 0");
        expect(r.stderr, fail).toMatch(/not pruned: Docker did not answer/);
      }
      const refused = prune([OLD], [], "rm");
      expect(refused.calls).toContain("rc 0");
      expect(refused.stderr).toMatch(/could not remove/);
    });
  },
);

describe(
  "[P0-15] moz-deploy seed-reset and init-env (P0-E review M2: behaviour, not source text)",
  { timeout: 60_000 },
  () => {
    it("[P0-15] seed-reset re-seeds with --reset on the current release, then runs the sign-in check on it", () => {
      setRelease("staging", SHA);
      const r = run("DEMO_RESET=on; cmd_seed_reset staging");
      expect(r.status).toBe(0);
      const seed = at(r.calls, new RegExp(`^compose ${SHA} run .*cli/seed\\.mjs --reset$`));
      const check = at(
        r.calls,
        new RegExp(`^compose ${SHA} run .*cli/demo-signin-check\\.mjs --url http://web-1:3000$`),
      );
      expect(seed).toBeGreaterThan(-1);
      expect(check).toBeGreaterThan(seed);
    });

    it("[P0-15] seed-reset fails loudly without a release, and when the sign-in check fails", () => {
      expect(run("DEMO_RESET=on; cmd_seed_reset staging").stderr).toMatch(
        /no release recorded for staging/,
      );
      setRelease("staging", SHA);
      const failed = run("DEMO_RESET=on; cmd_seed_reset staging", "signin");
      expect(failed.status).toBe(1);
      expect(failed.stderr).toMatch(/demo sign-in check failed/);
    });

    const units = (names: string[]): void => {
      mkdirSync(path.join(t, "systemd"), { recursive: true });
      for (const n of names) writeFileSync(path.join(t, "systemd", n), "");
    };

    it("[DR-02] while T-23 is open: seed-reset staging refuses and changes nothing; init-env switches the demo reset timer off", () => {
      setRelease("staging", SHA);
      const refused = run("cmd_seed_reset staging");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(
        /the demo reset is off: staging holds the client's demo shops \(TEMPORARY T-23/,
      );
      expect(refused.calls.some((c) => c.startsWith("compose "))).toBe(false);

      units([
        "moz-backup@.timer",
        "moz-basebackup@.timer",
        "moz-synthetic@.timer",
        "moz-seed-reset.timer",
      ]);
      const r = run("cmd_init_env staging");
      expect(r.status).toBe(0);
      expect(r.calls).toContain("systemctl disable --now --quiet moz-seed-reset.timer");
      expect(r.calls).not.toContain("systemctl enable --now --quiet moz-seed-reset.timer");
      expect(r.stderr).toMatch(/demo reset timer off \(T-23/);

      // A host without the unit (harden.sh not re-run) is fine: there is nothing to switch off.
      rmSync(path.join(t, "systemd", "moz-seed-reset.timer"));
      writeFileSync(path.join(t, "calls"), "");
      const bare = run("cmd_init_env staging");
      expect(bare.status).toBe(0);
      expect(bare.calls.some((c) => c.includes("moz-seed-reset"))).toBe(false);
    });

    it("[P0-15] init-env pins the backup key, sets the archive-off lever, enables both backup timers and (staging) the demo reset timer", () => {
      units([
        "moz-backup@.timer",
        "moz-basebackup@.timer",
        "moz-synthetic@.timer",
        "moz-seed-reset.timer",
      ]);
      const r = run("DEMO_RESET=on; cmd_init_env staging");
      expect(r.stderr).toMatch(/init-env staging: done/);
      expect(r.status).toBe(0);
      expect(r.calls).toContain("pin_backup_key staging");
      expect(
        readFileSync(path.join(t, "etc", "staging", "backup-lever", "archive-off"), "utf8"),
      ).toBe("");
      const enabled = r.calls.filter((c) => c.startsWith("systemctl enable"));
      expect(enabled).toEqual([
        "systemctl enable --now --quiet moz-backup@staging.timer",
        "systemctl enable --now --quiet moz-basebackup@staging.timer",
        "systemctl enable --now --quiet moz-synthetic@staging.timer",
        "systemctl enable --now --quiet moz-seed-reset.timer",
      ]);
    });

    it("[P0-15] init-env leaves the lever alone once wal-g has its keys, and production gets no demo reset timer", () => {
      units(["moz-backup@.timer", "moz-basebackup@.timer", "moz-synthetic@.timer"]);
      mkdirSync(path.join(t, "etc", "production", "walg"), { recursive: true });
      writeFileSync(path.join(t, "etc", "production", "walg", "walg.env"), "WALG=1\n");
      const r = run("cmd_init_env production");
      expect(r.status).toBe(0);
      expect(() =>
        readFileSync(path.join(t, "etc", "production", "backup-lever", "archive-off")),
      ).toThrow();
      expect(r.calls.filter((c) => c.startsWith("systemctl enable"))).toEqual([
        "systemctl enable --now --quiet moz-backup@production.timer",
        "systemctl enable --now --quiet moz-basebackup@production.timer",
        "systemctl enable --now --quiet moz-synthetic@production.timer",
      ]);
      expect(r.calls).toContain("gen_secret db-umami");
    });

    it("[P0-15] init-env refuses when harden.sh has not installed a timer", () => {
      units(["moz-backup@.timer", "moz-basebackup@.timer"]);
      const none = run("cmd_init_env staging");
      expect(none.status).toBe(1);
      expect(none.stderr).toMatch(/moz-synthetic@\.timer is not installed: run harden\.sh first/);
      units(["moz-synthetic@.timer"]);
      const r = run("DEMO_RESET=on; cmd_init_env staging");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/moz-seed-reset\.timer is not installed: run harden\.sh first/);
    });
  },
);

describe(
  "[P2-16] moz-deploy demo seed during a live load run (step K, KI-336)",
  { timeout: 60_000 },
  () => {
    const SEED = new RegExp(`^compose ${SHA} run --rm --no-deps -T worker node cli/seed\\.mjs$`);
    const SEED_LOAD = new RegExp(
      `^compose ${SHA} run --rm --no-deps -T -e LOAD_SEED_ALLOWED=1 worker node cli/seed\\.mjs$`,
    );

    it("[P2-16] a staging release passes LOAD_SEED_ALLOWED=1 to the seed process only while the backstop timer is active", () => {
      setRelease("staging", PREV);
      const quiet = run(`cmd_release staging ${SHA}`);
      expect(quiet.status).toBe(0);
      expect(quiet.calls.some((c) => SEED.test(c))).toBe(true);
      expect(quiet.calls.some((c) => c.includes("LOAD_SEED_ALLOWED"))).toBe(false);
      expect(quiet.calls).toContain("systemctl is-active --quiet moz-load-seed-backstop.timer");

      setRelease("staging", PREV);
      writeFileSync(path.join(t, "calls"), "");
      const live = run(`cmd_release staging ${SHA}`, "loadrun");
      expect(live.status).toBe(0);
      expect(live.calls.some((c) => SEED_LOAD.test(c))).toBe(true);
      expect(live.calls.filter((c) => c.includes("LOAD_SEED_ALLOWED"))).toHaveLength(1);
      expect(live.stderr).toMatch(/a load run is live/);
    });

    it("[P2-16] the weekly seed-reset does the same, with --reset", () => {
      setRelease("staging", SHA);
      const live = run("DEMO_RESET=on; cmd_seed_reset staging", "loadrun");
      expect(live.status).toBe(0);
      expect(live.calls).toContain(
        `compose ${SHA} run --rm --no-deps -T -e LOAD_SEED_ALLOWED=1 worker node cli/seed.mjs --reset`,
      );
    });

    it("[P2-16] production never seeds, so never looks at the timer or passes the flag", () => {
      setRelease("production", PREV);
      const r = run(`cmd_release production ${SHA}`, "loadrun");
      expect(r.status).toBe(0);
      expect(r.calls.some((c) => c.includes("is-active") || c.includes("LOAD_SEED_ALLOWED"))).toBe(
        false,
      );
      expect(run(`run_demo_seed production ${SHA}`, "loadrun").stderr).toMatch(/staging only/);
    });

    it("[P2-16] the timer name is the load seed's backstop unit", () => {
      const lib = readFileSync(
        path.resolve(import.meta.dirname, "lib", "staging-load-seed.sh"),
        "utf8",
      );
      const unit = /^LOAD_BACKSTOP=(\S+)$/m.exec(lib)?.[1];
      expect(readFileSync(helper, "utf8")).toMatch(
        new RegExp(`^readonly LOAD_BACKSTOP_TIMER=${String(unit)}\\.timer$`, "m"),
      );
    });
  },
);

describe(
  "[P2-16] moz-deploy load-test-ip (step N, design check 7 Dec)",
  { timeout: 60_000 },
  () => {
    // A recreated web container carries LOAD_TEST_IP exactly when the env file exists at that moment; FAIL
    // `stale:<svc>` makes a container keep its old state (a replica that did not pick the change up).
    const LT = String.raw`
NOW=${"$"}{NOW:-1796650000}
now_epoch() { echo "$NOW"; }
write_file() { echo "write_file $1 $2 $3" >>"$LOG"; cat >"$1"; }
release_infra() { echo "$T/infra"; }
compose() {
  local env=$1 sha=$2 last; shift 2
  echo "compose $sha $*" >>"$LOG"
  for last; do :; done
  if [[ $1 == up ]]; then
    has_fail "up:$sha:$last" && return 1
    if [[ $last == web-* ]] && ! has_fail "stale:$last"; then
      if [[ -f $T/etc/$env/env/load-test.env ]]; then echo 1 >"$T/has-$last"; else echo 0 >"$T/has-$last"; fi
    fi
  fi
  return 0
}
web_load_test_count() { cat "$T/has-$3" 2>/dev/null || echo 0; }
rm() { echo "rm $*" >>"$LOG"; if [[ $* == *load-test.env* ]]; then command rm "$@"; fi; return 0; }
`;
    const file = (): string => path.join(t, "etc", "staging", "env", "load-test.env");
    const NOW = 1796650000; // 2026-12-07T13:26:40Z
    const iso = (epoch: number): string => new Date(epoch * 1000).toISOString().replace(".000", "");
    const lt = (command: string, fail = "", now = NOW): Result => {
      const r = spawnSync(bash, ["-c", `source "$1"; ${STUBS}\n${LT}\n${command}`, "_", helper], {
        encoding: "utf8",
        env: { ...process.env, MOZ_T: t, FAIL: fail, NOW: String(now) },
      });
      const calls = readFileSync(path.join(t, "calls"), "utf8").trim().split("\n").filter(Boolean);
      return { status: r.status, stderr: r.stderr, calls };
    };
    const webUps = (calls: string[]): string[] =>
      calls.filter((c) => / up .*--force-recreate/.test(c)).map((c) => c.split(" ").at(-1) ?? "");
    const writeLoadTest = (until: string): void => {
      writeFileSync(file(), `LOAD_TEST_IP='81.2.69.160'\nLOAD_TEST_UNTIL='${until}'\n`);
    };

    beforeEach(() => {
      mkdirSync(path.join(t, "etc", "staging", "env"), { recursive: true });
      mkdirSync(path.join(t, "infra", "compose"), { recursive: true });
      writeFileSync(
        path.join(t, "infra", "compose", "staging.yml"),
        'env_file: [{ path: "${MOZ_ETC:?}/env/load-test.env", required: false }]\n',
      );
      setRelease("staging", SHA);
    });

    // The real function (the release tests stub it). `answers`: what each `docker inspect` says, the last one repeats.
    it.each([
      ["runs without a restart", ["running 0"], 0],
      ["ran before this release and restarted then", ["running 3"], 0],
      ["misses one look (Docker was busy)", ["running 0", "", "running 0"], 0],
      ["restarts while it is watched (KI-500)", ["running 0", "running 1"], 1],
      // Docker calls a container that waits for its next restart running too; only its status tells.
      ["waits for its next restart the whole time", ["restarting 5"], 1],
      ["stops while it is watched", ["running 0", "exited 0"], 1],
      ["is gone", [""], 1],
    ])("[P5-12] worker_stays_up: a worker that %s", (_what, answers, status) => {
      writeFileSync(path.join(t, "answers"), `${answers.join("\n")}\n`);
      const r = spawnSync(
        bash,
        [
          "-c",
          `source "$1"
          container_of() { echo w1; }
          sleep() { echo "$1" >>"$MOZ_T/slept"; }
          docker() {
            [[ $1 == inspect ]] || return 0
            [[ $3 == '{{.State.Status}} {{.RestartCount}}' ]] || exit 9
            local first; first=$(head -n 1 "$MOZ_T/answers")
            if (($(wc -l <"$MOZ_T/answers") > 1)); then tail -n +2 "$MOZ_T/answers" >"$MOZ_T/a2"; mv "$MOZ_T/a2" "$MOZ_T/answers"; fi
            [[ -n $first ]] && echo "$first" || return 1
          }
          worker_stays_up production ${SHA}`,
          "_",
          helper,
        ],
        { encoding: "utf8", env: { ...process.env, MOZ_T: t } },
      );
      expect(r.status).toBe(status);
      if (status) expect(r.stderr).toMatch(/worker does not stay up/);
      else {
        const slept = readFileSync(path.join(t, "slept"), "utf8").trim().split("\n").map(Number);
        expect(slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(20);
      }
    });

    it("[P2-16] web_load_test_count: 1 or 0 from the container's env; ? when the container is gone or its inspect fails (K4 review LOW 8)", () => {
      // The real function (no LT override): container_of and docker are stubbed; INSPECT says what inspect does.
      const count = (id: string, inspect: string): Result & { out: string } => {
        const r = spawnSync(
          bash,
          [
            "-c",
            `source "$1"; ${STUBS}
container_of() { printf '%s' "$ID"; }
docker() {
  case $INSPECT in
    with) printf 'PATH=/usr/bin\nLOAD_TEST_IP=81.2.69.160\n' ;;
    without) printf 'PATH=/usr/bin\n' ;;
    fail) echo "Error: No such object" >&2; return 1 ;;
  esac
}
web_load_test_count staging ${SHA} web-1`,
            "_",
            helper,
          ],
          { encoding: "utf8", env: { ...process.env, MOZ_T: t, ID: id, INSPECT: inspect } },
        );
        return { status: r.status, stderr: r.stderr, calls: [], out: r.stdout.trim() };
      };
      expect(count("abc123", "with").out).toBe("1");
      expect(count("abc123", "without").out).toBe("0");
      expect(count("", "with").out).toBe("?");
      // The container went between container_of and the inspect: never a 0 that would pass an `off` unchecked.
      const gone = count("abc123", "fail");
      expect(gone.out).toBe("?");
      expect(gone.status).toBe(0);
    });

    it("[P2-16] set: a 0600 root file with the dotted IP and UNTIL 6 h ahead (host clock), then web-1 and web-2 recreated carrying it", () => {
      const r = lt("cmd_load_test_ip staging 81-2-69-160");
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(file(), "utf8")).toContain(
        `LOAD_TEST_IP='81.2.69.160'\nLOAD_TEST_UNTIL='${iso(NOW + 6 * 3600)}'\n`,
      );
      expect(r.calls).toContain(`write_file ${file().replaceAll("\\", "/")} 0600 root:root`);
      expect(webUps(r.calls)).toEqual(["web-1", "web-2"]);
      expect(r.calls.filter((c) => c.startsWith("ready "))).toEqual([
        `ready ${SHA} web-1`,
        `ready ${SHA} web-2`,
      ]);
      expect(r.stderr).toContain(`active on web-1, web-2 until ${iso(NOW + 6 * 3600)}`);
      expect(r.stderr).not.toContain("81.2.69.160");
    });

    it("[P2-16] set: a replica that fails or doesn't pick it up → file removed, web back without it, non-zero", () => {
      for (const fail of [`ready:web-2`, "stale:web-2"]) {
        writeFileSync(path.join(t, "calls"), "");
        const r = lt("cmd_load_test_ip staging 81-2-69-160", fail);
        expect(r.status, fail).not.toBe(0);
        expect(existsSync(file()), fail).toBe(false);
        expect(r.stderr).toMatch(/not applied \(file removed, web back without it\)/);
      }
    });

    it("[P2-16] set: refused on a release whose compose file predates the exemption; nothing written or restarted", () => {
      writeFileSync(path.join(t, "infra", "compose", "staging.yml"), "services: {}\n");
      const r = lt("cmd_load_test_ip staging 81-2-69-160");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/predates the load-test IP exemption/);
      expect(existsSync(file())).toBe(false);
      expect(webUps(r.calls)).toEqual([]);
    });

    it("[P2-16] off: file removed, both replicas recreated and checked without it; a replica still carrying it fails", () => {
      writeLoadTest(iso(NOW + 3600));
      const r = lt("cmd_load_test_ip staging off");
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(file())).toBe(false);
      expect(webUps(r.calls)).toEqual(["web-1", "web-2"]);
      expect(r.stderr).toMatch(/removed from web-1, web-2/);

      writeLoadTest(iso(NOW + 3600));
      writeFileSync(path.join(t, "has-web-2"), "1\n");
      const stuck = lt("cmd_load_test_ip staging off", "stale:web-2");
      expect(stuck.status).not.toBe(0);
      expect(stuck.stderr).toMatch(/did not come back without it/);
    });

    it("[P2-16] prune: nothing without a file or far from UNTIL; within 15 min, past or unreadable → removed and web recreated", () => {
      const none = lt("cmd_load_test_ip staging prune");
      expect(none.status).toBe(0);
      expect(webUps(none.calls)).toEqual([]);

      writeLoadTest(iso(NOW + 16 * 60));
      const early = lt("cmd_load_test_ip staging prune");
      expect(early.status).toBe(0);
      expect(existsSync(file())).toBe(true);
      expect(webUps(early.calls)).toEqual([]);

      for (const until of [iso(NOW + 15 * 60), iso(NOW - 60), "garbage"]) {
        writeLoadTest(until);
        writeFileSync(path.join(t, "calls"), "");
        const r = lt("cmd_load_test_ip staging prune");
        expect(r.status, until).toBe(0);
        expect(existsSync(file()), until).toBe(false);
        expect(webUps(r.calls), until).toEqual(["web-1", "web-2"]);
      }
    });

    it("[P2-16] prune with no file does nothing, even on a host with no staging release yet (diff review LOW 3)", () => {
      rmSync(path.join(t, "data", "staging", "release-current"), { force: true });
      const r = lt("cmd_load_test_ip staging prune");
      expect(r.status, r.stderr).toBe(0);
      expect(r.calls).toEqual([]);
    });

    it("[P2-16] release and rollback drop a stale file before web rolls and keep a valid one (step O deploys under load)", () => {
      writeLoadTest(iso(NOW + 10 * 60));
      setRelease("staging", PREV);
      const stale = lt(`cmd_release staging ${SHA}`);
      expect(stale.status, stale.stderr).toBe(0);
      expect(existsSync(file())).toBe(false);
      expect(stale.stderr).toMatch(/load-test IP exemption expired: file removed/);

      writeLoadTest(iso(NOW + 3 * 3600));
      setRelease("staging", SHA, PREV);
      const valid = lt("cmd_rollback staging");
      expect(valid.status, valid.stderr).toBe(0);
      expect(existsSync(file())).toBe(true);

      writeLoadTest(iso(NOW - 1));
      setRelease("staging", SHA, PREV);
      expect(lt("cmd_rollback staging").status).toBe(0);
      expect(existsSync(file())).toBe(false);
    });
  },
);

describe("[P5-12] moz-deploy: Caddy's access logs readable by the worker (C-305)", () => {
  it("[P5-12] existing 0600 logs become 0640; a missing folder is fine", () => {
    const dir = path.join(t, "data", "staging", "caddy-logs");
    mkdirSync(dir, { recursive: true });
    for (const f of ["access.log", "access-2026-12-01T00-00-00.000.log"]) {
      writeFileSync(path.join(dir, f), "{}\n", { mode: 0o600 });
    }
    const res = run(
      "unset -f chmod; access_logs_readable staging && access_logs_readable production",
    );
    expect(res.status).toBe(0);
    for (const f of readdirSync(dir)) expect(statSync(path.join(dir, f)).mode & 0o777).toBe(0o640);
  });
});

describe(
  "[P5-12] moz-deploy synthetic (step D; design check M3, M5, L5)",
  { timeout: 60_000 },
  () => {
    const envFile = (e: string, role: string, body: string): void => {
      mkdirSync(path.join(t, "etc", e, "env"), { recursive: true });
      writeFileSync(path.join(t, "etc", e, "env", `${role}.env`), body);
    };
    const login = (e: string): void => {
      writeFileSync(path.join(t, "etc", e, "secrets", "synthetic-auth"), "f".repeat(64));
      writeFileSync(
        path.join(t, "etc", e, "secrets", "synthetic-auth.hash"),
        `$2a$14$${"b".repeat(53)}`,
      );
    };
    const checks = (calls: string[]): string[] =>
      calls.filter((c) => c.includes("synthetic-check"));

    it("[P5-12] the timer runs the checks on the current release when enabled; staging's run alone gets its own login", () => {
      setRelease("staging", SHA);
      envFile("staging", "worker", "SYNTHETIC_ENABLED='true'\n");
      login("staging");
      const r = run("cmd_synthetic staging admin");
      expect(r.status).toBe(0);
      expect(checks(r.calls)).toEqual([
        `compose ${SHA} run --rm --no-deps -T -e SYNTHETIC_BASIC_AUTH worker node cli/synthetic-check.mjs`,
      ]);
      // `synthetic:` + the 64-character password = 74 characters, in the run's environment only (never argv).
      expect(r.calls).toContain("auth-env synthetic:74");
      expect(r.calls.join("\n")).not.toContain("f".repeat(64));
      expect(r.stderr).toMatch(/synthetic staging: every check passed/);
    });

    it("[P5-12] production gets no basic-auth login, and the timer skips while the maintenance page is on", () => {
      setRelease("production", SHA);
      envFile("production", "worker", "SYNTHETIC_ENABLED='true'\n");
      envFile("production", "caddy", "MAINTENANCE='on'\n");
      const skipped = run("cmd_synthetic production admin");
      expect(skipped.status).toBe(0);
      expect(checks(skipped.calls)).toEqual([]);
      expect(skipped.stderr).toMatch(/maintenance page is on, skipped/);
      // CI's smoke refuses it: deploy.yml checks the maintenance page itself.
      const ci = run("cmd_synthetic production ci");
      expect(ci.status).toBe(1);
      expect(ci.stderr).toMatch(/the maintenance page is on/);
      envFile("production", "caddy", "MAINTENANCE='off'\n");
      const live = run("cmd_synthetic production admin");
      expect(live.status).toBe(0);
      expect(checks(live.calls)).toEqual([
        `compose ${SHA} run --rm --no-deps -T worker node cli/synthetic-check.mjs`,
      ]);
      expect(live.calls.some((c) => c.startsWith("auth-env"))).toBe(false);
    });

    it("[P5-12] the timer skips while SYNTHETIC_ENABLED isn't true or there is no release; CI's smoke runs regardless, or fails", () => {
      const none = run("cmd_synthetic staging admin");
      expect(none.status).toBe(0);
      expect(none.stderr).toMatch(/no release yet, skipped/);
      expect(run("cmd_synthetic staging ci").status).toBe(1);
      setRelease("staging", SHA);
      login("staging");
      envFile("staging", "worker", "SYNTHETIC_ENABLED='false'\n");
      const off = run("cmd_synthetic staging admin");
      expect(off.status).toBe(0);
      expect(checks(off.calls)).toEqual([]);
      expect(off.stderr).toMatch(/SYNTHETIC_ENABLED is not true, skipped/);
      expect(checks(run("cmd_synthetic staging ci").calls)).toHaveLength(1);
    });

    it("[P5-12] a failed check fails the run (the unit fails; health.synthetic alerts from the heartbeat)", () => {
      setRelease("staging", SHA);
      envFile("staging", "worker", "SYNTHETIC_ENABLED='true'\n");
      login("staging");
      const r = run("cmd_synthetic staging admin", "synthetic");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/synthetic staging: a check failed/);
    });

    // The gen_secret stub only logs: the password file is written here, as the real one would.
    const password = (e: string): void => {
      writeFileSync(path.join(t, "etc", e, "secrets", "synthetic-auth"), "f".repeat(64));
    };

    it("[P5-12] staging's login is generated once: a password, then its bcrypt hash from Caddy's own image", () => {
      password("staging");
      const r = run("ensure_synthetic_auth staging; generated_env staging caddy");
      expect(r.status).toBe(0);
      expect(r.calls).toContain("gen_secret synthetic-auth");
      expect(
        r.calls.filter((c) =>
          /^docker run --rm -i --network none caddy:\S+ caddy hash-password$/.test(c),
        ),
      ).toHaveLength(1);
      expect(
        readFileSync(path.join(t, "etc", "staging", "secrets", "synthetic-auth.hash"), "utf8"),
      ).toMatch(/^\$2a\$14\$a{53}$/);
      // Production's Caddy has no basic auth and gets no such value (the call log is cumulative: still one hash).
      expect(
        run("generated_env production caddy").calls.filter((c) => c.includes("hash-password")),
      ).toHaveLength(1);
    });

    it("[P5-12] no bcrypt hash back from Caddy: nothing is kept and the step fails", () => {
      password("staging");
      const r = run("ensure_synthetic_auth staging", "hash");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/caddy hash-password gave no bcrypt hash/);
      expect(existsSync(path.join(t, "etc", "staging", "secrets", "synthetic-auth.hash"))).toBe(
        false,
      );
    });
  },
);

describe(
  "[P5-12] moz-deploy: the worker env file Compose gets (fu-A-p512host D)",
  { timeout: 60_000 },
  () => {
    const write = (name: string): void => {
      mkdirSync(path.join(t, "etc", "staging", "env"), { recursive: true });
      writeFileSync(path.join(t, "etc", "staging", "env", name), "A='1'\n");
    };
    /** The real compose() with `env` (which would start Docker) replaced by one that prints its assignments. */
    const seen = (before: string, call = "compose"): string => {
      const script = String.raw`source "$1"
        etc_dir() { echo "$MOZ_T/etc/$1"; }
        release_dir() { echo "$MOZ_T/rel"; }; pg_image() { echo pg; }
        current_release() { echo ${SHA}; }; ensure_synthetic_auth() { :; }; secret() { echo pw; }
        env() { printf '%s\n' "$@" | grep '^MOZ_WORKER_ENV=' || echo none; }
        ${before}
        ${call === "compose" ? `compose staging ${SHA} ps` : call}`;
      mkdirSync(path.join(t, "rel", "infra"), { recursive: true });
      const r = spawnSync(bash, ["-c", script, "_", helper], {
        encoding: "utf8",
        env: { ...process.env, MOZ_T: t },
      });
      expect(r.status, r.stderr).toBe(0);
      return (r.stdout + r.stderr)
        .split("\n")
        .filter((l) => l === "none" || l.startsWith("MOZ_WORKER_ENV="))
        .join("|")
        .replace(`MOZ_WORKER_ENV=${t}/etc/staging/env/`, "");
    };

    it("[P5-12] moz-deploy's own calls pick the daemon file, the synthetic run its own", () => {
      for (const f of ["worker.env", "worker-daemon.env", "synthetic.env"]) write(f);
      expect(seen("WORKER_ENV_KIND=daemon")).toBe("worker-daemon.env");
      expect(seen("WORKER_ENV_KIND=daemon", "cmd_synthetic staging ci")).toBe("synthetic.env");
      expect(readFileSync(helper, "utf8")).toMatch(
        /^main\(\) \{[\s\S]*^ {2}WORKER_ENV_KIND=daemon$/m,
      );
    });

    it("[P5-12] staging's synthetic login reaches Compose in its environment, never in a process argument", () => {
      write("worker.env");
      const bin = path.join(t, "auth-bin");
      mkdirSync(bin, { recursive: true });
      mkdirSync(path.join(t, "rel", "infra"), { recursive: true });
      // Every process compose() starts is logged with its arguments; `docker` also logs the variable and its stdin.
      writeFileSync(
        path.join(bin, "docker"),
        `#!/bin/bash\necho "docker $*"; echo "value=\${SYNTHETIC_BASIC_AUTH-unset}"; echo "stdin=$(cat)"\n`,
        { mode: 0o755 },
      );
      const go = (call: string) =>
        spawnSync(
          bash,
          [
            "-c",
            String.raw`source <(sed "s|^readonly SAFE_PATH=|&$MOZ_BIN:|" "$1")
              etc_dir() { echo "$MOZ_T/etc/$1"; }
              release_dir() { echo "$MOZ_T/rel"; }; pg_image() { echo pg; }
              current_release() { echo ${SHA}; }; ensure_synthetic_auth() { :; }
              secret() { printf 'p@ss "w\ord$x'; }
              env() { printf 'env %s
' "$@"; command env "$@"; }
              ${call}`,
            "_",
            helper,
          ],
          {
            encoding: "utf8",
            input: "from-stdin",
            env: { ...process.env, MOZ_T: t, MOZ_BIN: bin },
          },
        );
      const r = go("cmd_synthetic staging ci");
      const lines = (r.stdout + r.stderr).split("\n");
      expect(r.status, r.stderr).toBe(0);
      expect(lines).toContain(String.raw`value=synthetic:p@ss "w\ord$x`);
      expect(lines).toContain("stdin=from-stdin");
      const argv = lines.filter((l) => l.startsWith("env ") || l.startsWith("docker "));
      expect(argv.some((l) => l.includes("-e SYNTHETIC_BASIC_AUTH worker"))).toBe(true);
      expect(argv.join("\n")).not.toContain("p@ss");
      // Every other call, and production's checks, have no such variable at all.
      expect(go(`compose staging ${SHA} ps`).stdout).toContain("value=unset");
      expect(go("cmd_synthetic production ci").stderr).toContain("value=unset");
    });

    it("[P5-12] before the first write-env after harden.sh (no smaller files) nothing changes", () => {
      write("worker.env");
      expect(seen("WORKER_ENV_KIND=daemon")).toBe("none");
      expect(seen("WORKER_ENV_KIND=daemon", "cmd_synthetic staging ci")).toBe("none");
    });

    it("[P5-12] loaded by another script (moz-shop-move), compose() is as before: no variable, the full worker.env", () => {
      for (const f of ["worker.env", "worker-daemon.env", "synthetic.env"]) write(f);
      expect(seen("")).toBe("none");
    });
  },
);
