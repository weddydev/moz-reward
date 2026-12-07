import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// P2-16 step M (DECISIONS 7 Dec "land the code before the staging steps"): the operator's wrapper for
// `gate:phase --part staging` and its load-seed helper. They run in the human's own terminal with staging secrets
// in hidden prompts, so these checks pin the properties that keep those secrets off disk, out of logs and away
// from production.
const RUN = "scripts/gate-staging-run.sh";
const LIB = "scripts/lib/staging-load-seed.sh";
const run = readFileSync(RUN, "utf8");
const lib = readFileSync(LIB, "utf8");
const code = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

describe("[P2-16] operator staging gate wrapper", () => {
  it("[P2-16] both scripts parse as bash", () => {
    for (const file of [RUN, LIB])
      expect(spawnSync("bash", ["-n", file], { encoding: "utf8" }).status).toBe(0);
  });

  it("[P2-16] secrets come from hidden prompts and are never echoed or put on a command line", () => {
    expect(run).toMatch(
      /read -rsp "Staging basic-auth password \(hidden\): " STAGING_BASIC_AUTH_PASSWORD/,
    );
    expect(run).toMatch(/read -rsp "Staging admin session cookie/);
    for (const v of ["STAGING_BASIC_AUTH_PASSWORD", "cookie", "LOAD_TOKENS_FILE"]) {
      expect(code(run + lib)).not.toMatch(
        new RegExp(`echo[^\\n]*\\$\\{?${v}\\b(?!_)[^}]*\\}?[^\\n]*$`, "m"),
      );
    }
    // Values never reach ssh/docker argv (the token file's *path* is only a local redirect target).
    for (const v of ["STAGING_BASIC_AUTH_PASSWORD", "cookie"])
      expect(code(run + lib)).not.toMatch(new RegExp(`(ssh|docker)[^\\n]*\\$\\{?${v}\\b`));
    expect(run).toMatch(/unset cookie/);
  });

  it("[P2-16] the cookie and token files are owner-only, under $HOME (mountable by Docker Desktop), and deleted at exit", () => {
    expect(run).toMatch(/umask 077 && mktemp "\$cookie_dir\/moz-admin-cookie\.XXXXXX"/);
    expect(lib).toMatch(/umask 077 && mktemp "\$LOAD_CACHE\/moz-load-tokens\.XXXXXX"/);
    expect(code(run + lib)).not.toMatch(/XDG_RUNTIME_DIR/);
    expect(run).toMatch(/trap 'rm -f "\$ADMIN_COOKIE_FILE"; load_cleanup' EXIT/);
    expect(lib).toMatch(/rm -f "\$LOAD_OWN_TOKENS"/);
    expect(lib).toMatch(/docker exec "\$LOAD_WEB" rm -f "\$LOAD_REMOTE_FILE"/);
  });

  it("[P2-16] SSH is pinned to the repo's host key, non-interactive, and aimed at VPS_HOST from deploy.yml", () => {
    expect(lib).toMatch(
      /ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=infra\/host\/known_hosts/,
    );
    const host = /^\s*VPS_HOST:\s*(\S+)\s*$/m.exec(
      readFileSync(".github/workflows/deploy.yml", "utf8"),
    )?.[1];
    const out = spawnSync("bash", ["-c", `source ${LIB} && printf %s "$LOAD_HOST"`], {
      encoding: "utf8",
    });
    expect(out.stdout).toBe(host);
  });

  it("[P2-16] LOAD_SEED_ALLOWED reaches only the load-seed CLI process on staging containers, never production", () => {
    for (const line of code(run + lib)
      .split("\n")
      .filter((l) => l.includes("LOAD_SEED_ALLOWED")))
      expect(line).toMatch(/docker exec -e LOAD_SEED_ALLOWED=1 /);
    expect(lib).toMatch(/^LOAD_WEB=moz-staging-web-1-1$/m);
    expect(lib).toMatch(/^LOAD_WORKER=moz-staging-worker-1$/m);
    expect(code(run + lib)).not.toMatch(/production/i);
  });

  it("[P2-16] the seed has a 6 h host backstop and the trap stops it after removing the seed", () => {
    expect(lib).toMatch(/systemd-run --on-active=6h "--unit=\$LOAD_BACKSTOP"/);
    const cleanup = /load_cleanup\(\) \{([\s\S]*?)\n\}/.exec(lib)?.[1] ?? "";
    expect(cleanup.indexOf("remove")).toBeGreaterThan(-1);
    expect(cleanup.indexOf("systemctl stop")).toBeGreaterThan(cleanup.indexOf("remove"));
  });

  /** Sources the helper with ssh stubbed: every remote call is printed, `remove` exits with `removeRc`. */
  const withStubs = (body: string, removeRc = 0, extraEnv: Record<string, string> = {}) =>
    spawnSync(
      "bash",
      [
        "-c",
        `source ${LIB}
         load_ssh() { echo "ssh $*"; [[ "$*" == *" remove"* ]] && return ${removeRc}; return 0; }
         ${body}`,
      ],
      { encoding: "utf8", env: { ...process.env, ...extraEnv } },
    );

  it("[P2-16] a failed remove keeps the 6 h backstop timer (security review MEDIUM, 7 Dec)", () => {
    const failed = withStubs("load_cleanup; echo rc=$?", 1);
    expect(failed.stdout).toMatch(/ remove/);
    expect(failed.stdout).not.toMatch(/systemctl stop/);
    expect(failed.stdout).toMatch(/rc=1/);
    expect(failed.stderr).toMatch(/backstop timer still removes the seed/);
    const ok = withStubs("load_cleanup; echo rc=$?", 0);
    expect(ok.stdout).toMatch(/systemctl stop moz-load-seed-backstop\.timer/);
    expect(ok.stdout).toMatch(/rc=0/);
  });

  it("[P2-16] the customer count is checked before it reaches the remote shell", () => {
    for (const bad of ["0", "1;id", "abc", "123456", ""]) {
      const out = withStubs(`load_seed_up '${bad}'; echo rc=$?`);
      expect(out.stdout).not.toMatch(/ssh /);
      expect(out.stdout).toMatch(/rc=2/);
    }
  });

  it("[P2-16] cleanup never deletes an operator's own LOAD_TOKENS_FILE; only the file this run made", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "moz-ops-"));
    const mine = path.join(dir, "tokens.json");
    writeFileSync(mine, "{}");
    try {
      // As in the wrapper: set -e, cleanup on EXIT, and the seed fails before any token file is made.
      const out = withStubs(
        `set -e; trap 'load_cleanup >/dev/null 2>&1 || true' EXIT; load_cli() { return 1; }; load_seed_up 10`,
        0,
        { LOAD_TOKENS_FILE: mine },
      );
      expect(out.status).not.toBe(0);
      expect(existsSync(mine)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
