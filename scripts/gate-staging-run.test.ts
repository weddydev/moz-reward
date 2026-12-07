import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
    expect(run).toMatch(/rm -f "\$ADMIN_COOKIE_FILE"\n  if \(\(load_seed\)\); then load_cleanup/);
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

describe("[P2-16] load-test IP exemption in the operator wrapper (step N, design check 7 Dec)", () => {
  const IPLIB = "scripts/lib/staging-load-test-ip.sh";
  const iplib = readFileSync(IPLIB, "utf8");
  /** The two helpers sourced with ssh and curl stubbed; every remote call and lookup is printed. */
  const ip = (
    body: string,
    opts: { trace?: string; on?: string; off?: string; replies?: string[] } = {},
  ) => {
    const home = mkdtempSync(path.join(tmpdir(), "moz-ip-"));
    const replies = (opts.replies ?? []).map((r) => `'${r}'`).join(" ");
    try {
      const out = spawnSync(
        "bash",
        [
          "-c",
          `source ${LIB}; source ${IPLIB}
           REPLIES=(${replies})
           load_ssh() {
             echo "ssh $*"
             if [[ "$*" == *" off" ]]; then printf '%s\\n' "$OFF_OUT"; else printf '%s\\n' "$ON_OUT"; fi
           }
           curl() {
             if [[ "$*" == *cdn-cgi/trace* ]]; then printf 'fl=1\\nip=%s\\nts=1\\n' "$TRACE_IP"; return 0; fi
             echo "lookup $*" >&2
             [[ "$*" != *PASSWORD* && "$*" != *s3cr3t* ]] || echo "SECRET ON ARGV" >&2
             # Runs in a command substitution: the count lives in a file.
             N=$(cat "$HOME/n" 2>/dev/null || echo 0); echo $((N + 1)) >"$HOME/n"
             local r=\${REPLIES[$N]:-200}
             case $r in
               app429) printf 'HTTP/2 429\\r\\nx-request-id: abc\\r\\nretry-after: 30\\r\\n\\r\\n' ;;
               cf429) printf 'HTTP/2 429\\r\\nserver: cloudflare\\r\\n\\r\\n' ;;
               *) printf 'HTTP/2 404\\r\\nx-request-id: abc\\r\\n\\r\\n' ;;
             esac
           }
           ${body}`,
        ],
        {
          encoding: "utf8",
          input: "\n",
          env: {
            ...process.env,
            HOME: home,
            STAGING_URL: "https://staging.mozrewards.com",
            STAGING_BASIC_AUTH_USER: "moz",
            STAGING_BASIC_AUTH_PASSWORD: "s3cr3t",
            TRACE_IP: opts.trace ?? "81.2.69.160",
            ON_OUT:
              opts.on ??
              "moz-deploy: load-test IP exemption active on web-1, web-2 until 2026-12-07T18:00:00Z",
            OFF_OUT: opts.off ?? "moz-deploy: load-test IP exemption removed from web-1, web-2",
          },
        },
      );
      const cache = path.join(home, ".cache", "moz-staging");
      // ssh's output is captured by the helper and shown on stderr: `all` has both streams.
      return {
        ...out,
        all: `${out.stdout}${out.stderr}`,
        leftovers: existsSync(cache) ? readdirSync(cache).length : 0,
      };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  it("[P2-16] the helper parses, never names production in code, and keeps the password off every command line", () => {
    expect(spawnSync("bash", ["-n", IPLIB], { encoding: "utf8" }).status).toBe(0);
    expect(code(iplib)).not.toMatch(/production/i);
    expect(code(iplib)).not.toMatch(/(ssh|curl|docker)[^\n]*STAGING_BASIC_AUTH_PASSWORD/);
    expect(code(iplib)).not.toMatch(/echo[^\n]*STAGING_BASIC_AUTH_PASSWORD/);
  });

  it("[P2-16] on: the dashed IPv4 Cloudflare reports goes to moz-deploy; nothing starts without 'active on web-1, web-2'", () => {
    const ok = ip('load_ip_up; echo "rc=$? ip=$LOAD_TEST_IP"');
    expect(ok.all).toMatch(/ssh sudo moz-deploy load-test-ip staging 81-2-69-160/);
    expect(ok.stdout).toMatch(/rc=0 ip=81\.2\.69\.160/);
    expect(ok.all).toMatch(/ip\.src eq 81\.2\.69\.160/);

    const half = ip('load_ip_up; echo "rc=$? on=$LOAD_IP_ON"', { on: "moz-deploy: web-2 failed" });
    expect(half.stdout).toMatch(/rc=1 on=1/); // cleanup still turns it off
    expect(half.stderr).toMatch(/not active on both replicas/);

    for (const trace of ["2a00:23c6:1::1", ""]) {
      const v6 = ip('load_ip_up; echo "rc=$?"', { trace });
      expect(v6.all, trace).not.toMatch(/ssh /);
      expect(v6.stdout, trace).toMatch(/rc=1/);
    }
  });

  it("[P2-16] off: confirmed by moz-deploy on both replicas, then the app's own 429 must come back (a Cloudflare 429 doesn't count)", () => {
    const back = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', {
      replies: ["200", "cf429", "app429"],
    });
    expect(back.all).toMatch(/ssh sudo moz-deploy load-test-ip staging off/);
    expect(back.stdout).toMatch(/429 again after 3 lookups/);
    expect(back.stdout).toMatch(/rc=0/);
    expect(back.stderr).not.toMatch(/SECRET ON ARGV/);
    expect(back.leftovers).toBe(0);

    const never = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', { replies: ["cf429"] });
    expect(never.stderr).toMatch(/removal NOT VERIFIED/);
    expect(never.stdout).toMatch(/rc=1/);
    expect(never.leftovers).toBe(0);

    const failed = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', { off: "moz-deploy: boom" });
    expect(failed.stderr).toMatch(/cleanup FAILED/);
    expect(failed.stderr).not.toMatch(/lookup /);
    expect(failed.stdout).toMatch(/rc=1/);

    const idle = ip('load_ip_cleanup; echo "rc=$?"');
    expect(idle.all).not.toMatch(/ssh /);
  });

  it("[P2-16] the wrapper turns the exemption on before the seed and off after it", () => {
    const body = code(run);
    expect(body.indexOf("load_ip_up")).toBeLessThan(body.indexOf("load_seed_up"));
    const cleanup = /cleanup_all\(\) \{([\s\S]*?)\n\}/.exec(run)?.[1] ?? "";
    expect(cleanup.indexOf("load_cleanup")).toBeGreaterThan(-1);
    expect(cleanup.indexOf("load_ip_cleanup")).toBeGreaterThan(cleanup.indexOf("load_cleanup"));
    expect(run).toMatch(/--launch\) launch=1 load_seed=1/);
  });

  it("[P2-16] --launch: 5,000 customers by default, test:load:launch against STAGING_URL, its exit kept through a failed cleanup", () => {
    expect(run).toMatch(/if \(\(launch\)\); then load_seed_up "\$\{LOAD_CUSTOMERS:-5000\}"/);
    expect(run).toMatch(/BASE_URL="\$STAGING_URL" pnpm -s test:load:launch\n  status=\$\?/);
    expect(run).toContain(`trap 'st=$?; cleanup_all || { ((st)) || st=1; }; exit "$st"' EXIT`);
    // The trap: a failed cleanup turns a passing run red, and never hides a failing one.
    const trap = (runRc: number, cleanRc: number) =>
      spawnSync(
        "bash",
        [
          "-c",
          `cleanup_all() { return ${cleanRc}; }
           trap 'st=$?; cleanup_all || { ((st)) || st=1; }; exit "$st"' EXIT
           exit ${runRc}`,
        ],
        { encoding: "utf8" },
      ).status;
    expect(trap(0, 0)).toBe(0);
    expect(trap(0, 1)).toBe(1);
    expect(trap(3, 1)).toBe(3);
    expect(trap(3, 0)).toBe(3);
  });
});
