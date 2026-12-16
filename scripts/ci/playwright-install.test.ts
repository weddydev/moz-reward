import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// KI-204 (4 and 7 Dec): `playwright install --with-deps` sat on the runner's Azure apt mirror at a few KB/s until
// the step limit cancelled a WebKit shard. The CI wrapper splits browsers from system packages, limits each
// attempt, and moves apt to archive.ubuntu.com before a retry. These checks drive it with a fake Playwright and a
// throwaway apt directory (GNU timeout and sed: Linux, as on CI).
const SCRIPT = path.resolve("scripts/ci/playwright-install.sh");
const linux = process.platform === "linux";
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sandbox(opts: {
  hangDeps?: number;
  failBrowsers?: number;
  mirrors?: string;
  sources?: string;
  sourcesList?: string;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), "pw-install-"));
  dirs.push(dir);
  const apt = path.join(dir, "apt");
  mkdirSync(path.join(apt, "apt.conf.d"), { recursive: true });
  mkdirSync(path.join(apt, "sources.list.d"));
  writeFileSync(
    path.join(apt, "apt-mirrors.txt"),
    opts.mirrors ??
      "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n",
  );
  writeFileSync(
    path.join(apt, "sources.list.d", "ubuntu.sources"),
    opts.sources ?? "Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: noble\n",
  );
  if (opts.sourcesList !== undefined)
    writeFileSync(path.join(apt, "sources.list"), opts.sourcesList);
  // Fake `playwright`: records each call; `install-deps` hangs for its first N calls, `install` fails for its first N.
  const fake = path.join(dir, "playwright");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${dir}/calls"
n=$(grep -c "^$1 " "${dir}/calls" || true)
if [ "$1" = install-deps ] && [ "$n" -le ${opts.hangDeps ?? 0} ]; then exec sleep 30; fi
if [ "$1" = install ] && [ "$n" -le ${opts.failBrowsers ?? 0} ]; then exit 1; fi
exit 0
`,
  );
  chmodSync(fake, 0o755);
  // Fake `apt-cache`: the runner's real one reads the whole package cache (seconds), too slow for these tests.
  const aptCache = path.join(dir, "apt-cache");
  writeFileSync(aptCache, `#!/usr/bin/env bash\necho "fake policy: $*"\n`);
  chmodSync(aptCache, 0o755);
  const run = (...browsers: string[]) =>
    spawnSync("bash", [SCRIPT, ...browsers], {
      encoding: "utf8",
      env: {
        ...process.env,
        PW_CMD: fake,
        APT_DIR: apt,
        SUDO: "",
        PW_SKIP_APT_CLEANUP: "1",
        PW_BROWSER_SECONDS: "5",
        PW_DEPS_SECONDS: "1",
        PW_KILL_AFTER_SECONDS: "1",
        PW_APT_CACHE: aptCache,
      },
    });
  const calls = () => readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n");
  const read = (rel: string) => readFileSync(path.join(apt, rel), "utf8");
  return { run, calls, read, apt };
}

describe.skipIf(!linux)("[P0-14] CI Playwright install survives a slow apt mirror (KI-204)", () => {
  it("[P0-14] parses as bash", () => {
    expect(spawnSync("bash", ["-n", SCRIPT]).status).toBe(0);
  });

  it("[P0-14] no browsers named: usage error, nothing installed", () => {
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/usage/);
  });

  it("[P0-14] a fast run installs the same browsers, then their packages, once each; the mirror stays", () => {
    const s = sandbox({});
    const r = s.run("chromium", "webkit");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(s.calls()).toEqual(["install chromium webkit", "install-deps chromium webkit"]);
    expect(s.read("apt-mirrors.txt")).toMatch(/azure\.archive\.ubuntu\.com/);
    expect(s.read("apt.conf.d/99moz-ci-retries")).toMatch(/Acquire::Retries "3";/);
    expect(s.read("apt.conf.d/99moz-ci-retries")).toMatch(/DPkg::Lock::Timeout "120";/);
  });

  it("[P0-14] a hung package install is cut at its limit and retried on archive.ubuntu.com", () => {
    const s = sandbox({ hangDeps: 1 });
    const r = s.run("chromium", "webkit");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/attempt 1 timed out/);
    expect(r.stdout).toMatch(
      /apt switched from azure\.archive\.ubuntu\.com to archive\.ubuntu\.com/,
    );
    expect(s.calls().filter((c) => c.startsWith("install-deps"))).toHaveLength(2);
    expect(s.read("apt-mirrors.txt")).not.toMatch(/azure/);
    expect(s.read("apt-mirrors.txt")).toMatch(/https:\/\/archive\.ubuntu\.com\/ubuntu\//);
    expect(s.read("sources.list.d/ubuntu.sources")).toMatch(
      /URIs: http:\/\/archive\.ubuntu\.com\/ubuntu\//,
    );
  });

  it("[P4-A close] before a retry the log names every apt source file and its URIs (KI-204: runner or mirror?)", () => {
    const s = sandbox({ hangDeps: 1 });
    const r = s.run("chromium");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/apt sources before the retry:/);
    expect(r.stdout).toMatch(/apt-mirrors\.txt: http:\/\/azure\.archive\.ubuntu\.com\/ubuntu\//);
    expect(r.stdout).toMatch(/sources\.list\.d\/ubuntu\.sources: URIs: http:\/\/azure\.archive/);
    expect(r.stdout).toMatch(/fake policy: policy/);
    // Logged before the switch, so it shows what the stalled attempt used.
    expect(r.stdout.indexOf("apt sources before the retry")).toBeLessThan(
      r.stdout.indexOf("apt switched"),
    );
  });

  it("[P4-A close] a fast run logs no apt diagnosis", () => {
    const r = sandbox({}).run("chromium");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/apt sources before the retry/);
  });

  it("[P0-14] Microsoft's apt source is switched off before the first attempt; Ubuntu's stay (KI-204, 403 on 16 Dec)", () => {
    const s = sandbox({});
    const list = path.join(s.apt, "sources.list.d");
    const ms = "deb [arch=amd64] https://packages.microsoft.com/ubuntu/26.04/prod resolute main\n";
    const mixed =
      "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\n\nTypes: deb\nURIs: https://packages.microsoft.com/repos/code\n";
    writeFileSync(path.join(list, "microsoft-prod.list"), ms);
    writeFileSync(path.join(list, "mixed.sources"), mixed);
    const r = s.run("chromium");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("apt source microsoft-prod.list switched off");
    expect(readdirSync(list).sort()).toEqual([
      "microsoft-prod.list.disabled",
      "mixed.sources",
      "ubuntu.sources",
    ]);
    expect(readFileSync(path.join(list, "microsoft-prod.list.disabled"), "utf8")).toBe(ms);
    expect(readFileSync(path.join(list, "mixed.sources"), "utf8")).toBe(mixed);
  });

  it("[P0-14] a mirror list with only the Azure host is rewritten, not emptied", () => {
    const s = sandbox({
      hangDeps: 1,
      mirrors: "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n",
    });
    expect(s.run("chromium").status).toBe(0);
    expect(s.read("apt-mirrors.txt")).toBe("http://archive.ubuntu.com/ubuntu/\tpriority:1\n");
  });

  it("[P0-14] a regional EC2 mirror (8 Dec runner image) is switched too, in the mirror list and every sources file", () => {
    // Run 48101471332: the image's apt-mirrors.txt named us-west-2.ec2.archive.ubuntu.com, the Azure-only match
    // never fired, and two shards lost all three 200 s attempts to it.
    const ec2 = "us-west-2.ec2.archive.ubuntu.com";
    const s = sandbox({
      hangDeps: 1,
      mirrors: `http://${ec2}/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\nhttp://security.ubuntu.com/ubuntu/\tpriority:3\n`,
      sources: `Types: deb\nURIs: http://${ec2}/ubuntu/\nSuites: resolute\n\nTypes: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\n`,
      sourcesList: `deb http://${ec2}/ubuntu/ resolute main\ndeb http://security.ubuntu.com/ubuntu/ resolute-security main\n`,
    });
    const r = s.run("chromium", "webkit");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      /apt switched from us-west-2\.ec2\.archive\.ubuntu\.com to archive\.ubuntu\.com/,
    );
    expect(s.read("apt-mirrors.txt")).toBe(
      "http://archive.ubuntu.com/ubuntu/\tpriority:2\nhttp://security.ubuntu.com/ubuntu/\tpriority:3\n",
    );
    expect(s.read("sources.list.d/ubuntu.sources")).toBe(
      "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute\n\nTypes: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\n",
    );
    expect(s.read("sources.list")).toBe(
      "deb http://archive.ubuntu.com/ubuntu/ resolute main\ndeb http://security.ubuntu.com/ubuntu/ resolute-security main\n",
    );
  });

  it("[P0-14] sources already on archive.ubuntu.com (and security.ubuntu.com) are left alone on a retry", () => {
    const plain =
      "http://archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://security.ubuntu.com/ubuntu/\tpriority:2\n";
    const sources = "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: noble\n";
    const s = sandbox({ hangDeps: 1, mirrors: plain, sources });
    const r = s.run("chromium");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/apt switched/);
    expect(s.read("apt-mirrors.txt")).toBe(plain);
    expect(s.read("sources.list.d/ubuntu.sources")).toBe(sources);
  });

  it("[P0-14] packages that never arrive fail the step after three limited attempts", () => {
    const s = sandbox({ hangDeps: 9 });
    const r = s.run("chromium");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/system packages \(chromium\): failed after 3 attempts/);
    expect(s.calls().filter((c) => c.startsWith("install-deps"))).toHaveLength(3);
  });

  it("[P0-14] a failed browser download is retried once without touching apt", () => {
    const s = sandbox({ failBrowsers: 1 });
    const r = s.run("chromium");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/browsers \(chromium\): attempt 1 failed \(exit 1\)/);
    expect(s.calls()).toEqual(["install chromium", "install chromium", "install-deps chromium"]);
    expect(s.read("apt-mirrors.txt")).toMatch(/azure/);
  });
});

describe("[P0-14] every workflow installs Playwright through the wrapper (KI-204)", () => {
  const workflows = readdirSync(".github/workflows")
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ f, text: readFileSync(path.join(".github/workflows", f), "utf8") }));

  it("[P0-14] no bare `playwright install --with-deps`; each wrapper step has a limit of at most 15 minutes", () => {
    let steps = 0;
    for (const { f, text } of workflows) {
      expect(text, f).not.toMatch(/playwright install(-deps)? /);
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!line.includes("scripts/ci/playwright-install.sh")) return;
        steps++;
        const limit = /timeout-minutes:\s*(\d+)/.exec(lines[i + 1] ?? "");
        expect(limit, `${f}:${i + 2} needs timeout-minutes`).not.toBeNull();
        expect(Number(limit?.[1]), `${f}:${i + 2}`).toBeLessThanOrEqual(15);
      });
    }
    expect(steps).toBeGreaterThanOrEqual(7);
  });
});
