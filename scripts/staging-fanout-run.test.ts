import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// P3-14 criterion 4: the operator's fan-out run on staging (scripts/staging-fanout-run.sh) and the helper it shares
// with gate-staging-run.sh (scripts/lib/staging-load-seed.sh). These pin that the flag reaches only the CLI process,
// the size is checked before any remote shell, and the seed always goes again (cleanup at exit, 6 h backstop).
const RUN = "scripts/staging-fanout-run.sh";
const LIB = "scripts/lib/staging-load-seed.sh";
const run = readFileSync(RUN, "utf8");
const code = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

/** Sources the helper with ssh stubbed: every remote call is printed. */
const withStubs = (body: string) =>
  spawnSync("bash", ["-c", `source ${LIB}\nload_ssh() { echo "ssh $*"; return 0; }\n${body}`], {
    encoding: "utf8",
  });

describe("[P3-14] staging fan-out run (criterion 4)", () => {
  it("[P3-14] parses as bash; LOAD_SEED_ALLOWED only on the CLI's docker exec; never names production", () => {
    expect(spawnSync("bash", ["-n", RUN], { encoding: "utf8" }).status).toBe(0);
    for (const line of code(run)
      .split("\n")
      .filter((l) => l.includes("LOAD_SEED_ALLOWED")))
      expect(line).toMatch(/docker exec -e LOAD_SEED_ALLOWED=1 /);
    expect(code(run)).not.toMatch(/production/i);
    // SSH only: no HTTP to staging, no password or cookie prompt.
    expect(code(run)).not.toMatch(/curl|read -rsp|STAGING_URL/);
  });

  it("[P3-14] the same 6 h backstop as the launch seed is armed first, then the fan-out seed in the worker container", () => {
    const out = withStubs(`load_cli() { echo "cli $*"; }; load_fanout_up 10000`);
    const lines = out.stdout.split("\n").filter((l) => /^(ssh|cli) /.test(l));
    // The backstop before the seed (security review L3): a seed is never on staging without its timer.
    expect(lines).toEqual([
      "ssh sudo systemctl stop moz-load-seed-backstop.timer moz-load-seed-backstop.service",
      "ssh sudo systemctl reset-failed moz-load-seed-backstop.timer moz-load-seed-backstop.service",
      "ssh sudo systemd-run --on-active=6h --unit=moz-load-seed-backstop docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove",
      "cli moz-staging-worker-1 seed --fanout 10000",
    ]);
  });

  it("[P3-14] VPS_SSH_USER must look like a Unix user name before it reaches ssh", () => {
    for (const bad of ["root;id", "a b", "-oProxyCommand=x", "Admin", "1user", "u@h"]) {
      const out = spawnSync("bash", [RUN], {
        encoding: "utf8",
        env: { ...process.env, VPS_SSH_USER: bad, FANOUT_MEMBERS: "10" },
      });
      expect(out.status, bad).toBe(2);
      expect(out.stderr, bad).toMatch(/VPS_SSH_USER must be a user name/);
    }
    const unlisted = spawnSync("bash", [RUN], {
      encoding: "utf8",
      env: { ...process.env, VPS_SSH_USER: "root", FANOUT_MEMBERS: "10" },
    });
    expect(unlisted.status).toBe(2);
    expect(unlisted.stderr).toMatch(/root is no VPS admin user/);
  });

  it("[P3-14] the member count is checked before it reaches the remote shell (helper and wrapper)", () => {
    for (const bad of ["0", "10001", "1;id", "abc", "1e4", ""]) {
      const out = withStubs(`load_cli() { echo "cli $*"; }; load_fanout_up '${bad}'; echo rc=$?`);
      expect(out.stdout, bad).not.toMatch(/ssh |cli /);
      expect(out.stdout, bad).toMatch(/rc=2/);
      const wrapper = spawnSync("bash", [RUN], {
        encoding: "utf8",
        env: { ...process.env, FANOUT_MEMBERS: bad || "x", VPS_SSH_USER: "nobody" },
      });
      expect(wrapper.status, bad).toBe(2);
      expect(wrapper.stderr, bad).toMatch(/FANOUT_MEMBERS must be 1-10000/);
    }
    const extra = spawnSync("bash", [RUN, "--launch"], { encoding: "utf8" });
    expect(extra.status).toBe(2);
  });

  it("[P3-14] the seed goes at exit whatever happened: cleanup trap set before the seed, the fan-out's exit kept", () => {
    const trap = run.indexOf("trap 'st=$?; fanout_cleanup");
    expect(trap).toBeGreaterThan(-1);
    expect(trap).toBeLessThan(run.indexOf('load_fanout_up "$members"'));
    expect(run).toMatch(
      /fanout_cleanup\(\) \{\n {2}trap '' INT TERM HUP\n[\s\S]*?load_cleanup\n\}/,
    );
    expect(run).toMatch(/load_cli "\$LOAD_WORKER" fanout\nstatus=\$\?/);
    // One staging run at a time: the same lock file as gate-staging-run.sh.
    expect(run).toMatch(/run_lock="\$cache\/run\.lock"/);
    expect(readFileSync("scripts/gate-staging-run.sh", "utf8")).toMatch(
      /run_lock="\$cookie_dir\/run\.lock"/,
    );
  });
});
