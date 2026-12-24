import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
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
const PROMPTS = "scripts/lib/staging-prompts.sh";
const prompts = readFileSync(PROMPTS, "utf8");
const code = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

describe("[P2-16] operator staging gate wrapper", () => {
  it("[P2-16] both scripts parse as bash", () => {
    for (const file of [RUN, LIB, PROMPTS])
      expect(spawnSync("bash", ["-n", file], { encoding: "utf8" }).status).toBe(0);
  });

  it("[P2-16] secrets come from hidden prompts and are never echoed or put on a command line", () => {
    expect(prompts).toMatch(
      /IFS= read -rsp "Staging basic-auth password \(hidden\): " STAGING_BASIC_AUTH_PASSWORD/,
    );
    expect(prompts).toMatch(/IFS= read -rsp "Staging admin cookie: paste only the VALUE of/);
    for (const v of ["STAGING_BASIC_AUTH_PASSWORD", "cookie", "LOAD_TOKENS_FILE", "answer"]) {
      expect(code(run + lib + prompts)).not.toMatch(
        new RegExp(`echo[^\\n]*\\$\\{?${v}\\b(?!_)[^}]*\\}?[^\\n]*$`, "m"),
      );
    }
    // Values never reach ssh/docker argv (the token file's *path* is only a local redirect target).
    for (const v of ["STAGING_BASIC_AUTH_PASSWORD", "cookie"])
      expect(code(run + lib)).not.toMatch(new RegExp(`(ssh|docker)[^\\n]*\\$\\{?${v}\\b`));
    // The cookie goes straight from the hidden prompt into the 0600 file, never a variable of the wrapper.
    expect(run).toMatch(/staging_ask_admin_cookie "\$ADMIN_COOKIE_FILE" \|\| exit 2/);
    expect(code(run)).not.toMatch(/\bcookie=/);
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

  it("[P2-16] the backstop's systemd-run argv works on systemd 255 and clears a leftover unit first (step K2, KI-338)", () => {
    const out = withStubs(
      `load_cli() { echo "cli $*"; }; mktemp() { echo "$HOME/.cache/moz-staging/t"; }
       load_ssh() { echo "ssh $*"; [[ "$*" == *" cat "* ]] && echo '{}'; return 0; }
       load_seed_up 10`,
    );
    const ssh = out.stdout.split("\n").filter((l) => l.startsWith("ssh "));
    const run = ssh.findIndex((l) => l.includes("systemd-run"));
    // Exactly this argv: systemd 255's systemd-run rejects `--timer-property=RemainAfterElapsed=…` ("Unknown
    // assignment"; its table spells it RemainAfterElapse) and aborted the H-88 re-run. Only options it accepts.
    expect(ssh[run]).toBe(
      "ssh sudo systemd-run --on-active=6h --unit=moz-load-seed-backstop docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove",
    );
    expect(code(lib)).not.toMatch(/--(timer-)?property=/);
    // A waiting timer (stop) and a failed backstop service (reset-failed: a failed transient unit stays loaded and
    // blocks the name) from an earlier run are cleared before the name is reused (security review K, LOW L1).
    expect(ssh[run - 2]).toBe(
      "ssh sudo systemctl stop moz-load-seed-backstop.timer moz-load-seed-backstop.service",
    );
    expect(ssh[run - 1]).toBe(
      "ssh sudo systemctl reset-failed moz-load-seed-backstop.timer moz-load-seed-backstop.service",
    );
  });

  it("[P3-14] the seed sends the load offers after the backstop is up and before the sessions (step K)", () => {
    const out = withStubs(
      `load_cli() { echo "cli $*"; }; mktemp() { echo "$HOME/.cache/moz-staging/t"; }
       load_ssh() { echo "ssh $*"; [[ "$*" == *" cat "* ]] && echo '{}'; return 0; }
       load_seed_up 10`,
    );
    const lines = out.stdout.split("\n");
    const at = (needle: string) => lines.findIndex((l) => l.includes(needle));
    expect(at("cli moz-staging-worker-1 offers")).toBeGreaterThan(
      at("cli moz-staging-worker-1 seed"),
    );
    expect(at("cli moz-staging-worker-1 offers")).toBeGreaterThan(at("systemd-run"));
    expect(at("cli moz-staging-web-1-1 sessions")).toBeGreaterThan(
      at("cli moz-staging-worker-1 offers"),
    );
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

// Spawns the sourced helpers several times per test: above vitest's 5 s default on a busy laptop (KI-229, WSL 9 Dec).
describe(
  "[P2-16] load-test IP exemption in the operator wrapper (step N, design check 7 Dec)",
  { timeout: 60_000 },
  () => {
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
            `source ${LIB}; source ${PROMPTS}; source ${IPLIB}
           REPLIES=(${replies})
           sleep() { echo "pace $*" >&2; }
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
               401) printf 'HTTP/2 401\\r\\nwww-authenticate: Basic realm="restricted"\\r\\n\\r\\n' ;;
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

      const half = ip('load_ip_up; echo "rc=$? on=$LOAD_IP_ON"', {
        on: "moz-deploy: web-2 failed",
      });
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

      // Every lookup waits for its pace slot (KI-339): under Cloudflare's planned H-46 rule, inside our 60 s window.
      expect(back.stderr.match(/^pace 0\.4$/gm)?.length).toBe(3);

      const never = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', {
        replies: Array<string>(80).fill("cf429"),
      });
      expect(never.stderr).toMatch(/removal NOT VERIFIED/);
      // The tally says why: Cloudflare answered itself, so the app never saw enough lookups.
      expect(never.stderr).toMatch(
        /app answered 0, Cloudflare answered 80 itself, other\/no answer 0/,
      );
      expect(never.stdout).toMatch(/rc=1/);
      expect(never.leftovers).toBe(0);

      // Wrong basic auth: Caddy's 401 stops the check at once and says so (no 80 useless lookups).
      const auth = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', { replies: ["401"] });
      expect(auth.stderr.match(/^lookup /gm)?.length).toBe(1);
      expect(auth.stderr).toMatch(/refused the basic auth \(401\).*NOT VERIFIED/);
      expect(auth.stdout).toMatch(/rc=1/);
      expect(auth.leftovers).toBe(0);

      const failed = ip('LOAD_IP_ON=1; load_ip_cleanup; echo "rc=$?"', { off: "moz-deploy: boom" });
      expect(failed.stderr).toMatch(/cleanup FAILED/);
      expect(failed.stderr).not.toMatch(/lookup /);
      expect(failed.stdout).toMatch(/rc=1/);

      const idle = ip('load_ip_cleanup; echo "rc=$?"');
      expect(idle.all).not.toMatch(/ssh /);
    });

    it("[P2-16] the check's pace stays under Cloudflare's 50-per-10 s rule and reaches the app's 61st lookup inside 60 s (KI-339)", () => {
      const vars = spawnSync(
        "bash",
        ["-c", `source ${IPLIB}; echo "$LOAD_IP_GAP $LOAD_IP_CHECKS"`],
        {
          encoding: "utf8",
        },
      ).stdout.trim();
      const [gap, checks] = vars.split(" ").map(Number);
      expect(10 / (gap ?? 0)).toBeLessThanOrEqual(25); // half Cloudflare's 50 per 10 s (RUNBOOK §17)
      expect(61 * (gap ?? 1)).toBeLessThanOrEqual(30); // leaves 30 s of the 60 s window for latency
      expect(checks).toBeGreaterThanOrEqual(75);
      expect(iplib).toMatch(/staging_ask_enter "\[load-ip\] Press Enter once the rule is on/);
      expect(iplib).not.toMatch(/read -r?p /);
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
  },
);

describe("[P2-16] operator prompts refuse a pasted session cookie (step K2)", () => {
  // Shapes of a real staging cookie (never a real one): signed value `<token>.<signature>`, percent-escaped.
  const VALUE = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY.Zz9%2Fq8Rw7%2Bt6%3D";
  const COOKIE = `__Host-moz.session_token=${VALUE}`;
  const sh = (body: string, input: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "moz-prompt-"));
    try {
      const out = spawnSync("bash", ["-c", `source ${PROMPTS}; F=${dir}/c; : >"$F"; ${body}`], {
        encoding: "utf8",
        input,
      });
      const file = existsSync(`${dir}/c`) ? readFileSync(`${dir}/c`, "utf8") : "";
      return { ...out, file, all: `${out.stdout}${out.stderr}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("[P2-16] detection: a cookie, its value or any long token is flagged; a user name or a short answer is not", () => {
    const flagged = (s: string) =>
      spawnSync("bash", ["-c", `source ${PROMPTS}; staging_looks_like_token "$1"`, "_", s])
        .status === 0;
    for (const s of [
      COOKIE,
      VALUE,
      "a%2Fb",
      "x".repeat(24),
      "moz.session_token",
      "QmFzZTY0LWlzaC10b2tlbi12YWx1ZQ",
    ])
      expect(flagged(s), s).toBe(true);
    for (const s of ["", "moz", "badeshah", "y", "ok done", "staging-ops.user"])
      expect(flagged(s), s).toBe(false);
  });

  it("[P2-16] user prompt: hidden, a pasted cookie is dropped unused with a revoke hint, then asked again", () => {
    const out = sh(
      'staging_ask_user moz; echo "rc=$? user=$STAGING_BASIC_AUTH_USER"',
      `${COOKIE}\n\n`,
    );
    expect(out.stdout).toMatch(/rc=0 user=moz/);
    expect(out.stderr).toMatch(
      /looked like the admin session cookie, not a user name: it was NOT used/,
    );
    expect(out.stderr).toMatch(/sign out of staging admin to revoke it/);
    expect(out.all).not.toContain(VALUE);
    expect(prompts).toMatch(/IFS= read -rsp "Staging basic-auth user \(hidden; Enter for/);
    expect(sh('staging_ask_user moz; echo "user=$STAGING_BASIC_AUTH_USER"', "\n").stdout).toMatch(
      /user=moz/,
    );
    const stuck = sh('staging_ask_user moz; echo "rc=$?"', `${COOKIE}\n`.repeat(3));
    expect(stuck.stdout).toMatch(/rc=1/);
    expect(sh('staging_ask_user moz; echo "rc=$?"', "").stdout).toMatch(/rc=1/); // EOF never loops
  });

  it("[P2-16] Enter prompt: hidden, a pasted cookie is refused and the prompt asks again", () => {
    const out = sh('staging_ask_enter "go: "; echo "rc=$?"', `${VALUE}\n\n`);
    expect(out.stdout).toMatch(/rc=0/);
    expect(out.stderr).toMatch(/not an Enter press: it was NOT used/);
    expect(out.all).not.toContain(VALUE);
    expect(sh('staging_ask_enter "go: "; echo "rc=$?"', `${VALUE}\n`.repeat(3)).stdout).toMatch(
      /rc=1/,
    );
  });

  it("[P2-16] cookie prompt: the bare value (or name=value) lands in the file as the session cookie; Enter skips", () => {
    expect(sh('staging_ask_cookie "$F"', `${VALUE}\n`).file).toBe(`${COOKIE}\n`);
    expect(sh('staging_ask_cookie "$F"', `${COOKIE}\n`).file).toBe(`${COOKIE}\n`);
    expect(sh('staging_ask_cookie "$F"; echo "rc=$?"', "\n")).toMatchObject({
      file: "",
      stdout: "rc=0\n",
    });
    // A whole Cookie header is refused unused, then the value is taken.
    const header = sh('staging_ask_cookie "$F"', `a=b; ${COOKIE}\n${VALUE}\n`);
    expect(header.stderr).toMatch(/one cookie value only/);
    expect(header.file).toBe(`${COOKIE}\n`);
    expect(header.all).not.toContain(VALUE);
  });
});

const RIGHT = "R1ght-pass!"; // the staging password the stub accepts (shape only, never a real one)
const TYPED = "Hunter2-typed"; // something typed at the user prompt: never shown, never used
const STUBS: Record<string, string> = {
  "ssh-add": "exit 0",
  // Step K4: `$FAIL_ON` makes the matching remote call fail; `$INT_ON` makes it press Ctrl+C on the wrapper and on
  // itself (as a terminal's Ctrl+C reaches the whole foreground group), then say whether it lived through it.
  ssh: [
    'echo "ssh $*" >>"$LOG"',
    'if [[ -n ${INT_ON-} && "$*" == *"$INT_ON"* ]]; then kill -INT "$PPID"; kill -INT $$; echo "ssh survived Ctrl+C" >>"$LOG"; fi',
    // `$HUP_ON`: the terminal is closed during the matching remote call (the whole foreground group gets HUP).
    'if [[ -n ${HUP_ON-} && "$*" == *"$HUP_ON"* ]]; then kill -HUP "$PPID"; kill -HUP $$; echo "ssh survived HUP" >>"$LOG"; fi',
    '[[ -n ${FAIL_ON-} && "$*" == *"$FAIL_ON"* ]] && exit 1',
    'if [[ "$*" == *" off" ]]; then echo "moz-deploy: load-test IP exemption removed from web-1, web-2"; else echo "moz-deploy: load-test IP exemption active on web-1, web-2 until x"; fi',
  ].join("\n"),
  // `$TSTP_ON`: the gate presses Ctrl+Z on the wrapper, and says whether it ignores Ctrl+Z itself (inherited).
  pnpm: [
    'echo "pnpm $*" >>"$LOG"',
    // `$HUP_RUN`: the terminal is closed while the gate runs.
    'if [[ -n ${HUP_RUN-} ]]; then kill -HUP "$PPID"; exit 0; fi',
    "if [[ -n ${TSTP_ON-} ]]; then",
    '  kill -TSTP "$PPID"',
    '  if [[ -r /proc/$$/status ]]; then m=$(sed -n "s/^SigIgn:[[:space:]]*//p" /proc/$$/status); (( (16#$m >> 19) & 1 )) && echo "pnpm ignores TSTP" >>"$LOG"; fi',
    "fi",
    "exit 0",
  ].join("\n"),
  sleep: "exit 0",
  // Answers as Caddy + the app would: the basic auth and the session cookie come only from `-H @<file>`. The
  // password the stub accepts is $RIGHT (env); every call is logged with its path and the header file's mode.
  curl: [
    'url=""; hdr=""; mode=""',
    'for a in "$@"; do',
    "  url=$a",
    '  if [[ $a == @* ]]; then f=$(printf %s "$a" | cut -c2-); hdr="$hdr$(cat "$f")"$\'\\n\'; mode=$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f"); fi',
    "done",
    '[[ "$*" == *"$RIGHT"* || "$*" == *Cookie* || "$*" == *session_token* ]] && echo "SECRET ON ARGV" >>"$LOG"',
    "p=$(sed -E 's#^https?://[^/]+##; s#[?].*##' <<<\"$url\")",
    'echo "curl $p mode=$mode" >>"$LOG"',
    // `$DOWN_ON`: Caddy answers, the app behind it doesn't.
    "[[ -n ${DOWN_ON-} ]] && { printf 'HTTP/2 502\\r\\n\\r\\n'; exit 0; }",
    "[[ $p == /cdn-cgi/trace ]] && { printf 'ip=81.2.69.160\\n'; exit 0; }",
    'want="Authorization: Basic $(printf \'moz:%s\' "$RIGHT" | base64)"',
    'grep -qxF "$want" <<<"$hdr" || { printf \'HTTP/2 401\\r\\n\\r\\n\'; exit 0; }',
    // The removal check's shop lookup: the app's own 429 (the limit is back).
    "[[ $p == /s/ZZ0000 ]] && { printf 'HTTP/2 429\\r\\nx-request-id: a\\r\\nretry-after: 30\\r\\n\\r\\n'; exit 0; }",
    'case "$(sed -n \'s/^Cookie: __Host-moz.session_token=//p\' <<<"$hdr")" in',
    "  good | '') printf 'HTTP/2 200\\r\\n\\r\\n' ;;",
    "  signedout) printf 'HTTP/2 307\\r\\nlocation: /staff/sign-in?returnTo=%%2Fadmin%%2Fsystem\\r\\n\\r\\n' ;;",
    "  nototp) printf 'HTTP/2 307\\r\\nlocation: https://staging.mozrewards.com/staff/security\\r\\n\\r\\n' ;;",
    "  *) printf 'HTTP/2 403\\r\\n\\r\\n' ;;",
    "esac",
  ].join("\n"),
};
/**
 * The whole wrapper, run with ssh-add/ssh/curl/pnpm stubbed on PATH; `input` answers its hidden prompts. `hold`
 * (step K4): another process holds the run lock (as a running or suspended wrapper does) and earlier runs' files
 * are in the cache; `files` lists the cache afterwards. `leftovers` leaves out the lock file (it stays, by design).
 */
// The describes that call it set `timeout: 60_000`: a stubbed run takes 2–6 s on the Mac (bash 3.2), above vitest's
// 5 s default, and each run is capped at 20 s here (KI-229).
const wrapper = (
  input: string,
  args: string[] = [],
  opts: { env?: Record<string, string>; hold?: boolean; before?: (home: string) => void } = {},
) => {
  const home = mkdtempSync(path.join(tmpdir(), "moz-k3-"));
  try {
    const bin = path.join(home, "bin");
    mkdirSync(bin);
    for (const [name, body] of Object.entries(STUBS)) {
      writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    }
    const log = path.join(home, "log");
    writeFileSync(log, "");
    opts.before?.(home);
    const hold = [
      'c=$HOME/.cache/moz-staging; mkdir -p "$c"',
      'touch "$c"/moz-admin-cookie.old "$c"/moz-auth-header.old "$c"/moz-load-tokens.old',
      'exec 9>"$c/run.lock"; flock 9; echo $$ >&9; echo "holder $$"',
      `bash ${RUN} "$@" 9>&-`,
    ].join("\n");
    const out = spawnSync("bash", opts.hold ? ["-c", hold, "_", ...args] : [RUN, ...args], {
      encoding: "utf8",
      input,
      timeout: 20_000,
      killSignal: "SIGKILL",
      env: {
        ...process.env,
        HOME: home,
        LOG: log,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        VPS_SSH_USER: "badeshah",
        STAGING_URL: "https://staging.mozrewards.com",
        RIGHT,
        ...opts.env,
      },
    });
    const cache = path.join(home, ".cache", "moz-staging");
    const files = existsSync(cache) ? readdirSync(cache).sort() : [];
    return {
      ...out,
      all: `${out.stdout}${out.stderr}`,
      calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
      files,
      cacheMode: existsSync(cache) ? (statSync(cache).mode & 0o777).toString(8) : null,
      leftovers: files.filter((f) => f !== "run.lock"),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

describe(
  "[P2-16] the wrapper checks the credentials before it changes staging (step K3)",
  { timeout: 60_000 },
  () => {
    // H-88 run 4 (7 Dec): something other than Enter was typed at the user prompt and shown on screen; every request
    // then got Caddy's 401, yet the run seeded, loaded, scanned and rehearsed for ~30 min. Now the user is the
    // default only (never echoed), and one request each proves the basic auth and the admin cookie first.
    it("[P2-16] user: only Enter or the default is taken; anything else is never shown and asked again", () => {
      const enter = wrapper(`\n${RIGHT}\n\n`);
      expect(enter.stderr).toMatch(/\[prompt\] basic-auth user: moz \(default\)/);
      const typed = wrapper(`${TYPED}\nmoz\n${RIGHT}\n\n`);
      expect(typed.stderr).toMatch(/Only the staging user moz .*NOT used and not shown/);
      expect(typed.stderr).toMatch(/basic-auth user: moz \(default\)/);
      expect(typed.all).not.toContain(TYPED);
      expect(typed.status).toBe(0);
      const stuck = wrapper(`${TYPED}\n`.repeat(3));
      expect(stuck.status).toBe(2);
      expect(stuck.all).not.toContain(TYPED);
      expect(stuck.calls).toEqual([]);
    });

    it("[P5-14] VPS_SSH_USER must be a listed admin's plain user name before anything else happens", () => {
      const bad = [
        "-oProxyCommand=x",
        "root;id",
        "a b",
        "Badeshah",
        "1user",
        "u@h",
        "a".repeat(33),
      ];
      for (const user of bad) {
        const out = wrapper("", [], { env: { VPS_SSH_USER: user } });
        expect(out.status, user).toBe(2);
        expect(out.stderr, user).toMatch(/VPS_SSH_USER must be a user name/);
        expect(out.calls, user).toEqual([]);
      }
      for (const user of ["root", "nobody"]) {
        const out = wrapper("", [], { env: { VPS_SSH_USER: user } });
        expect(out.status, user).toBe(2);
        expect(out.stderr, user).toMatch(/is no VPS admin user .*badeshah talha/);
        expect(out.calls, user).toEqual([]);
      }
    });

    it("[P5-14] the cache folder: an open mode from earlier is closed; a link is refused with nothing asked or run", () => {
      const open = wrapper(`\n${RIGHT}\n\n`, [], {
        before: (home) => {
          const cache = path.join(home, ".cache", "moz-staging");
          mkdirSync(cache, { recursive: true });
          chmodSync(cache, 0o755);
        },
      });
      expect(open.status, open.stderr).toBe(0);
      expect(open.cacheMode).toBe("700");
      const link = wrapper(`\n${RIGHT}\n\n`, [], {
        before: (home) => {
          mkdirSync(path.join(home, "elsewhere"));
          mkdirSync(path.join(home, ".cache"));
          symlinkSync(path.join(home, "elsewhere"), path.join(home, ".cache", "moz-staging"));
        },
      });
      expect(link.status).toBe(2);
      expect(link.stderr).toMatch(/must be your own folder, not a link/);
      expect(link.stderr).not.toContain("[prompt]");
      expect([link.calls, link.files]).toEqual([[], []]);
    });

    it("[P2-16] wrong password: 401 → said plainly, asked again; stops after 3 with nothing run on staging", () => {
      const out = wrapper(`\nwrong-1\nwrong-2\nwrong-3\n`, ["--load-test-ip", "--load-seed"]);
      expect(out.status).toBe(2);
      expect(
        out.stderr.match(
          /staging refused the basic auth: wrong password \(nothing was changed on staging\)/g,
        ),
      ).toHaveLength(3);
      expect(out.stderr).toMatch(/no working password after 3 tries; stopping/);
      // Only the three preflight requests: no trace lookup, no ssh, no seed, no gate.
      expect(out.calls).toEqual(Array(3).fill("curl /manifest.webmanifest mode=600"));
      expect(out.all).not.toMatch(/wrong-\d/);
      expect(out.leftovers).toEqual([]);

      const second = wrapper(`\nwrong-1\n${RIGHT}\n\n`);
      expect(second.status).toBe(0);
      expect(second.calls).toEqual([
        "curl /manifest.webmanifest mode=600",
        "curl /manifest.webmanifest mode=600",
        "pnpm -s gate:phase --part staging --out .artifacts/P2-16/gate-staging",
      ]);
      expect(second.stderr).toMatch(/basic auth accepted/);
      expect(second.all).not.toContain(RIGHT);
    });

    it("[P2-16] staging not answering 200 to the check stops the run before anything changes staging", () => {
      const home = mkdtempSync(path.join(tmpdir(), "moz-k3-"));
      const down = spawnSync(
        "bash",
        [
          "-c",
          `source ${PROMPTS}
         curl() { printf 'HTTP/2 502\\r\\n\\r\\n'; }
         STAGING_BASIC_AUTH_USER=moz; staging_ask_password; echo "rc=$?"`,
        ],
        {
          encoding: "utf8",
          input: "pw\n",
          env: { ...process.env, HOME: home, STAGING_URL: "https://s.example" },
        },
      );
      rmSync(home, { recursive: true, force: true });
      expect(down.stdout).toMatch(/rc=1/);
      expect(down.stderr).toMatch(
        /answered HTTP 502 to the basic-auth check.*nothing was changed on staging/,
      );
    });

    it("[P2-16] admin cookie: checked on /admin/system without following redirects; a stale one is asked again", () => {
      const ok = wrapper(`\n${RIGHT}\ngood\n`);
      expect(ok.stderr).toMatch(/admin cookie accepted/);
      expect(ok.calls).toEqual([
        "curl /manifest.webmanifest mode=600",
        "curl /admin/system mode=600",
        "pnpm -s gate:phase --part staging --out .artifacts/P2-16/gate-staging",
      ]);

      const stale = wrapper(`\n${RIGHT}\nsignedout\nnototp\ngood\n`, ["--load-seed"]);
      expect(stale.stderr).toMatch(
        /the admin cookie isn't a valid admin session \(signed out, expired, or older than 2 h\): sign in again and paste the new value/,
      );
      expect(stale.stderr).toMatch(/two-factor sign-in \(TOTP\) isn't set up or done/);
      expect(stale.calls.slice(0, 4)).toEqual([
        "curl /manifest.webmanifest mode=600",
        "curl /admin/system mode=600",
        "curl /admin/system mode=600",
        "curl /admin/system mode=600",
      ]);
      // Only after both checks pass does anything touch staging (the seed's ssh), then the gate, then the cleanup.
      expect(stale.calls[4]).toMatch(/^ssh /);
      expect(stale.calls.findIndex((c) => c.startsWith("pnpm -s gate:phase"))).toBeGreaterThan(4);
      expect(stale.status).toBe(0);
      expect(stale.all).not.toMatch(/signedout|nototp|=good/);

      const stuck = wrapper(`\n${RIGHT}\nsignedout\nsignedout\nsignedout\n`, ["--load-test-ip"]);
      expect(stuck.status).toBe(2);
      expect(stuck.stderr).toMatch(/no working admin cookie after 3 tries; stopping/);
      expect(stuck.calls.some((c) => /^(ssh|pnpm) |cdn-cgi/.test(c))).toBe(false);
      expect(stuck.leftovers).toEqual([]);

      const skipped = wrapper(`\n${RIGHT}\nsignedout\n\n`);
      expect(skipped.status).toBe(0);
      expect(skipped.stderr).toMatch(/no admin cookie: the System page read will be NOT VERIFIED/);
    });

    it("[P2-16] no secret reaches a command line or the screen during the checks", () => {
      const out = wrapper(`\n${RIGHT}\ngood\n`);
      expect(out.calls).not.toContain("SECRET ON ARGV");
      expect(out.all).not.toContain(RIGHT);
      expect(out.leftovers).toEqual([]);
    });
  },
);

describe(
  "[P2-16] the wrapper runs once at a time, can't be paused, and finishes its cleanup (step K4)",
  { timeout: 60_000 },
  () => {
    // Code review 7 Dec (APPROVE WITH FIXES): a run stopped with Ctrl+Z kept its EXIT trap, so a later `fg`/exit could
    // clean up (remove the seed, turn the exemption off) under a newer run (KI-341); a second Ctrl+C cut the cleanup.
    const HOST = spawnSync("bash", ["-c", `source ${LIB} && printf %s "$LOAD_HOST"`], {
      encoding: "utf8",
    }).stdout;
    // The cleanup's remove (the 6 h backstop's systemd-run carries the same CLI call, without `sudo` in front).
    const REMOVE =
      "sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove";

    it("[P2-16] a second wrapper refuses while another holds the run lock, and touches nothing", () => {
      const out = wrapper(`\n${RIGHT}\ngood\n`, ["--load-test-ip", "--load-seed"], { hold: true });
      const holder = /holder (\d+)/.exec(out.stdout)?.[1] ?? "none";
      expect(out.status).toBe(2);
      expect(out.stderr).toMatch(
        /another gate-staging-run is running or suspended: [\d ]+ — end it first/,
      );
      expect(out.stderr).toContain(holder);
      expect(out.stderr).toMatch(/kill -KILL <pid>`, which runs no cleanup/);
      expect(out.stderr).toMatch(/--cleanup-only/);
      // No preflight, no ssh, no gate, and the earlier run's files are still there (the holder owns them).
      expect(out.calls).toEqual([]);
      expect(out.files).toEqual([
        "moz-admin-cookie.old",
        "moz-auth-header.old",
        "moz-load-tokens.old",
        "run.lock",
      ]);
    });

    it("[P2-16] Ctrl+Z is ignored by the wrapper and every child; the usage says Ctrl+C stops cleanly", () => {
      const out = wrapper(`\n${RIGHT}\n\n`, [], { env: { TSTP_ON: "1" } });
      expect(out.signal).toBeNull(); // never stopped (a stopped run would be killed at the timeout)
      expect(out.status).toBe(0);
      if (existsSync("/proc/self/status")) expect(out.calls).toContain("pnpm ignores TSTP");
      expect(code(run)).toMatch(/^trap '' TSTP$/m);
      const help = wrapper("", ["--help"]);
      expect(help.status).toBe(0);
      expect(help.stderr).toMatch(/Ctrl\+C stops the run and cleans up/);
      expect(help.stderr).toMatch(/Ctrl\+Z is ignored/);
    });

    it("[P2-16] Ctrl+C during the cleanup is ignored: every step still runs and the run ends green", () => {
      const out = wrapper(`\n${RIGHT}\n\n\n`, ["--load-test-ip", "--load-seed"], {
        env: { INT_ON: REMOVE },
      });
      expect(out.stderr).toMatch(/cleaning up \(about 2 min\), Ctrl\+C ignored/);
      expect(out.calls).toContain(
        "pnpm -s gate:phase --part staging --out .artifacts/P2-16/gate-staging",
      );
      expect(out.calls).toContain("ssh survived Ctrl+C");
      const after = out.calls.slice(out.calls.indexOf("ssh survived Ctrl+C"));
      expect(after.some((c) => c.includes("systemctl stop moz-load-seed-backstop"))).toBe(true);
      expect(after.some((c) => c.endsWith("load-test-ip staging off"))).toBe(true);
      expect(after).toContain("curl /s/ZZ0000 mode=600");
      expect(out.status).toBe(0);
    });

    it("[P5-14] a terminal closed during the cleanup, or during the run, doesn't cut the cleanup", () => {
      const during = wrapper(`\n${RIGHT}\n\n\n`, ["--load-test-ip", "--load-seed"], {
        env: { HUP_ON: REMOVE },
      });
      expect(during.calls).toContain("ssh survived HUP");
      expect(during.status).toBe(0);
      const run = wrapper(`\n${RIGHT}\n\n\n`, ["--load-test-ip", "--load-seed"], {
        env: { HUP_RUN: "1" },
      });
      expect(run.calls.some((c) => c.endsWith(REMOVE))).toBe(true);
      expect(run.status).not.toBe(0); // the gate never finished
      for (const out of [during, run]) {
        const after = out.calls.slice(out.calls.findIndex((c) => c.endsWith(REMOVE)));
        expect(after.some((c) => c.includes("systemctl stop moz-load-seed-backstop"))).toBe(true);
        expect(after.some((c) => c.endsWith("load-test-ip staging off"))).toBe(true);
        expect(out.leftovers).toEqual([]);
      }
    });

    it("[P2-16] a failed cleanup step names its exact command and points at --cleanup-only", () => {
      const out = wrapper(`\n${RIGHT}\n\n\n`, ["--load-test-ip", "--load-seed"], {
        env: { FAIL_ON: REMOVE },
      });
      expect(out.status).toBe(1);
      expect(out.stderr).toContain(
        `cleanup FAILED: ssh badeshah@${HOST} sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove`,
      );
      expect(out.stderr).toMatch(/run it again: bash scripts\/gate-staging-run\.sh --cleanup-only/);
      // The seed is still there, so its 6 h backstop stays; the exemption still goes.
      const after = out.calls.slice(out.calls.findIndex((c) => c.endsWith(REMOVE)));
      expect(after.some((c) => c.includes("systemctl stop"))).toBe(false);
      expect(after.some((c) => c.endsWith("load-test-ip staging off"))).toBe(true);

      const off = wrapper(`\n${RIGHT}\n\n\n`, ["--load-test-ip"], { env: { FAIL_ON: " off" } });
      expect(off.status).toBe(1);
      expect(off.stderr).toContain(
        `cleanup FAILED: ssh badeshah@${HOST} sudo moz-deploy load-test-ip staging off`,
      );
      expect(off.stderr).toMatch(/bash scripts\/gate-staging-run\.sh --cleanup-only/);
      for (const l of ["staging-load-seed.sh", "staging-load-test-ip.sh"])
        expect(readFileSync(`scripts/lib/${l}`, "utf8"), l).toMatch(
          /run it again: bash scripts\/gate-staging-run\.sh --cleanup-only/,
        );
    });

    it("[P2-16] --cleanup-only: the preflight, then only the cleanup (seed, backstop, exemption, limit check)", () => {
      const out = wrapper(`\n${RIGHT}\n`, ["--cleanup-only"], { hold: false });
      expect(out.status).toBe(0);
      const remote = out.calls
        .filter((c) => c.startsWith("ssh "))
        .map((c) => c.replace(/^.* -- /, ""));
      expect(remote).toEqual([
        "sudo docker exec moz-staging-web-1-1 rm -f /tmp/moz-load-tokens.json",
        "sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove",
        "sudo systemctl stop moz-load-seed-backstop.timer moz-load-seed-backstop.service",
        "sudo systemctl reset-failed moz-load-seed-backstop.timer moz-load-seed-backstop.service",
        "sudo moz-deploy load-test-ip staging off",
      ]);
      // No admin cookie prompt or read, no seed, no exemption on, no gate or load.
      expect(out.calls.filter((c) => c.startsWith("curl "))).toEqual([
        "curl /manifest.webmanifest mode=600",
        "curl /s/ZZ0000 mode=600",
      ]);
      expect(out.calls.some((c) => c.startsWith("pnpm "))).toBe(false);
      expect(out.stdout).toMatch(/429 again after 1 lookups/);
      expect(out.leftovers).toEqual([]);

      const bad = wrapper(`\nwrong\nwrong\nwrong\n`, ["--cleanup-only"]);
      expect(bad.status).toBe(2);
      expect(bad.calls.some((c) => c.startsWith("ssh "))).toBe(false);
    });

    it("[P5-14] --cleanup-only with staging down: every SSH step still runs, only the limit check is NOT VERIFIED", () => {
      const out = wrapper(`\n${RIGHT}\n`, ["--cleanup-only"], { env: { DOWN_ON: "1" } });
      const remote = out.calls
        .filter((c) => c.startsWith("ssh "))
        .map((c) => c.replace(/^.* -- /, ""));
      expect(remote).toEqual([
        "sudo docker exec moz-staging-web-1-1 rm -f /tmp/moz-load-tokens.json",
        REMOVE,
        "sudo systemctl stop moz-load-seed-backstop.timer moz-load-seed-backstop.service",
        "sudo systemctl reset-failed moz-load-seed-backstop.timer moz-load-seed-backstop.service",
        "sudo moz-deploy load-test-ip staging off",
      ]);
      expect(out.calls.filter((c) => c.startsWith("curl "))).toEqual([
        "curl /manifest.webmanifest mode=600",
      ]);
      expect(out.stderr).toMatch(/answered HTTP 502[^]*cleaning up over SSH anyway/);
      expect(out.stderr).toMatch(/limit check NOT VERIFIED/);
      // Said before any SSH step (cleanup_all's first line comes later), and never a prompt: the input had none left.
      const notice = out.stderr.search(
        /check that no Deploy is running and take the staging freeze \(pnpm parallel staging freeze/,
      );
      expect(notice).toBeGreaterThan(-1);
      expect(notice).toBeLessThan(out.stderr.indexOf("[cleanup] cleaning up"));
      expect(out.stderr).toMatch(/--cleanup-only once staging answers/);
      expect(out.stdout).not.toMatch(/H-83: delete the Cloudflare skip rule now/);
      expect(out.status).toBe(1);
      expect(out.leftovers).toEqual([]);

      // Any other run still stops there, before anything touches staging.
      const run = wrapper(`\n${RIGHT}\n`, ["--load-seed"], { env: { DOWN_ON: "1" } });
      expect(run.status).toBe(2);
      expect(run.calls.some((c) => c.startsWith("ssh "))).toBe(false);
    });

    it("[P2-16] flags are checked before any prompt: unknown wrapper flags and extra args are refused", () => {
      for (const args of [
        ["--load-seeds"],
        ["--loadseed"],
        ["--launch=5000"],
        ["--cleanup"],
        ["--launch", "--out", "x"],
        ["--load-test-ip", "--launch", "extra"],
        ["--cleanup-only", "--load-seed"],
        ["--cleanup-only", "--out", "x"],
        ["--out", "x", "--load-seed"],
      ]) {
        const out = wrapper(`\n${RIGHT}\ngood\n`, args);
        expect(out.status, args.join(" ")).toBe(2);
        expect(out.stderr, args.join(" ")).toMatch(/Usage: VPS_SSH_USER=/);
        expect(out.calls, args.join(" ")).toEqual([]);
      }
      // Gate args still pass through after the wrapper's own flags.
      const ok = wrapper(`\n${RIGHT}\n\n`, ["--skip", "zap"]);
      expect(ok.calls).toContain(
        "pnpm -s gate:phase --part staging --out .artifacts/P2-16/gate-staging --skip zap",
      );
    });

    it("[P2-16] prompts keep what was typed exactly (IFS= read), and an unknown staging user stops at once", () => {
      const pw = spawnSync(
        "bash",
        [
          "-c",
          `source ${PROMPTS}; staging_probe() { echo "200 "; }
         staging_ask_password 2>/dev/null; printf '[%s]' "$STAGING_BASIC_AUTH_PASSWORD"`,
        ],
        { encoding: "utf8", input: " pass word \n" },
      );
      expect(pw.stdout).toBe("[ pass word ]");
      const nouser = spawnSync(
        "bash",
        ["-c", `source ${PROMPTS}; staging_ask_user ""; echo "rc=$?"`],
        {
          encoding: "utf8",
          input: "\n",
        },
      );
      expect(nouser.stdout).toMatch(/rc=1/);
      expect(nouser.stderr).toMatch(/BASIC_AUTH_USER.*infra\/deploy\/staging\.env/);
      // The probe never sends a request with an empty user or password.
      const probe = spawnSync(
        "bash",
        [
          "-c",
          `source ${PROMPTS}; curl() { echo CURL; }; STAGING_URL=https://s.example
         STAGING_BASIC_AUTH_USER=""; STAGING_BASIC_AUTH_PASSWORD=x; staging_probe /x; echo "rc=$?"`,
        ],
        { encoding: "utf8", env: { ...process.env, HOME: tmpdir() } },
      );
      expect(probe.stdout).not.toMatch(/CURL/);
      expect(probe.stdout).toMatch(/rc=1/);
      expect(code(run)).toMatch(/\[\[ -n \$default_user \]\] \|\| \{/);
    });

    it("[P2-16] admin cookie of a non-owner: 403 is said plainly and asked again", () => {
      const out = wrapper(`\n${RIGHT}\nnotowner\ngood\n`);
      expect(out.stderr).toMatch(/that account isn't an admin owner \(403\)/);
      expect(out.stderr).toMatch(/admin cookie accepted/);
      expect(out.calls.filter((c) => c === "curl /admin/system mode=600")).toHaveLength(2);
      expect(out.status).toBe(0);
      expect(out.all).not.toMatch(/notowner/);
    });
  },
);
