import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adminUsers,
  assertRemoteSafe,
  assertStagingUrl,
  assertSha,
  deployDispatchArgs,
  freezeCheck,
  k6Step,
  parseDeployStatus,
  parseGateArgs,
  pickDispatchedRun,
  deployRunsArgs,
  ghLogin,
  pinnedStagingHost,
  reconciliationStep,
  refuseProduction,
  REMOTE,
  rollbackStep,
  scrubIntegrity,
  scrubSecrets,
  spawnOptions,
  sshArgs,
  sshTarget,
  stagingMissing,
  systemIntegrity,
  vpsHost,
  zapArgs,
  zapEnvFile,
  zapStep,
  ZAP_IMAGE,
  type RunResult,
  type StagingDeps,
} from "./lib/gate-staging";
import { formatQueueLag, parseQueueLag } from "./lib/queue-lag-lines";

const SHA_N = "a".repeat(40);
const SHA_PREV = "b".repeat(40);
const PASSWORD = "s3cret-basic-pw";
/** A process env for a test (the project's ProcessEnv type requires NODE_ENV). */
const env = (vars: Record<string, string>): NodeJS.ProcessEnv =>
  vars as unknown as NodeJS.ProcessEnv;
const ENV = env({
  STAGING_URL: "https://staging.mozrewards.com",
  STAGING_BASIC_AUTH_USER: "moz",
  STAGING_BASIC_AUTH_PASSWORD: PASSWORD,
});
const ok = (stdout = "", code = 0): RunResult => ({ code, stdout, stderr: "", seconds: 0 });

type Call = { file: string; args: readonly string[]; env?: NodeJS.ProcessEnv | undefined };

let out: string;
beforeEach(() => {
  out = mkdtempSync(path.join(tmpdir(), "gate-staging-test-"));
});
afterEach(() => {
  rmSync(out, { recursive: true, force: true });
});

/** Fake deps: `answer` decides each child's result; the clock moves 1 s per call. */
function deps(
  answer: (c: Call) => RunResult | Promise<RunResult>,
  over: Partial<StagingDeps> = {},
): { deps: StagingDeps; calls: Call[] } {
  const calls: Call[] = [];
  let t = 1_800_000_000_000;
  return {
    calls,
    deps: {
      run: async (file, args, opts) => {
        const c = { file, args, env: opts?.env };
        calls.push(c);
        return answer(c);
      },
      env: ENV,
      outDir: out,
      target: () => "talha@203.0.113.7",
      knownHosts: "/repo/infra/host/known_hosts",
      fetch: () => Promise.reject(new Error("no fetch in this test")),
      now: () => (t += 1000),
      sleep: () => Promise.resolve(),
      log: () => undefined,
      ...over,
    },
  };
}

const remoteOf = (c: Call): string => c.args.slice(c.args.indexOf("--") + 1).join(" ");

/** P4-10 step F: the Market reveal and game lines a fully proven smoke prints (tests/load/lib/load-report.js). */
const PROVEN_P4 = "k6-reveals: ok 7 refused 90 failed 0\nk6-games: ok 12 refused 0 failed 0";

describe("[P2-16] gate:phase arguments: --part local|staging and --out under .artifacts only", () => {
  it("defaults to both parts and no out folder; takes both flag forms", () => {
    expect(parseGateArgs([])).toEqual({ part: "all", out: null });
    expect(parseGateArgs(["--part", "local"]).part).toBe("local");
    expect(parseGateArgs(["--part=staging"]).part).toBe("staging");
    expect(parseGateArgs(["--out", ".artifacts/P2-16"]).out).toBe(
      path.normalize(".artifacts/P2-16"),
    );
  });

  it("refuses a bad part, an out folder outside .artifacts, a missing value and unknown flags", () => {
    expect(() => parseGateArgs(["--part", "production"])).toThrow(/local or staging/);
    expect(() => parseGateArgs(["--part"])).toThrow(/needs a value/);
    expect(() => parseGateArgs(["--part", "--out"])).toThrow(/needs a value/);
    expect(() => parseGateArgs(["--out", "/tmp/x"])).toThrow(/under \.artifacts/);
    expect(() => parseGateArgs(["--out", ".artifacts/../src"])).toThrow(/under \.artifacts/);
    expect(() => parseGateArgs(["--out", ".artifacts"])).toThrow(/under \.artifacts/);
    expect(() => parseGateArgs(["--force"])).toThrow(/unknown argument/);
  });
});

describe("[P2-16] gate:phase staging steps act on staging only (security design F1)", () => {
  it("production and malformed SHAs are refused before any process starts", () => {
    expect(refuseProduction("staging")).toBe("staging");
    expect(() => refuseProduction("production")).toThrow(/staging only/);
    expect(assertSha(SHA_N)).toBe(SHA_N);
    for (const bad of ["A".repeat(40), "a".repeat(39), `${"a".repeat(39)};`, "HEAD"])
      expect(() => assertSha(bad)).toThrow(/40 lower-case hex/);
    expect(() => deployDispatchArgs("main")).toThrow(/40 lower-case hex/);
    expect(deployDispatchArgs(SHA_N)).toEqual([
      "workflow",
      "run",
      "deploy.yml",
      "--ref",
      "main",
      "-f",
      "environment=staging",
      "-f",
      "action=deploy",
      "-f",
      `sha=${SHA_N}`,
    ]);
  });

  it("every allowlisted remote command passes the remote check; anything else is refused", () => {
    for (const cmd of Object.values(REMOTE))
      expect(() => {
        assertRemoteSafe(cmd);
      }).not.toThrow();
    const base = ["sudo", "docker", "exec", "moz-staging-worker-1"];
    expect(() => {
      assertRemoteSafe(["sudo", "moz-deploy", "status", "production"]);
    }).toThrow(/production/);
    expect(() => {
      assertRemoteSafe([...base, "env"]);
    }).toThrow(/command word "env"/);
    expect(() => {
      assertRemoteSafe(["sudo", "docker", "inspect", "moz-staging-worker-1"]);
    }).toThrow(/inspect/);
    expect(() => {
      assertRemoteSafe([...base, "sh", "-c", "id;cat /etc/passwd"]);
    }).toThrow(/argument/);
    expect(() => {
      assertRemoteSafe([...base, "$(id)"]);
    }).toThrow(/argument/);
    expect(() => {
      assertRemoteSafe([...base, "--show=$(id)"]);
    }).toThrow(/argument/);
    expect(() => {
      assertRemoteSafe([...base, "-", "--"]);
    }).toThrow(/argument/);
    expect(() => {
      assertRemoteSafe(["sudo", "docker", "ps"]);
    }).toThrow(/staging stack/);
  });

  it("ssh runs one allowlisted command with batch mode and the pinned host key, after `--`", () => {
    const args = sshArgs("talha@203.0.113.7", "integrity", "/k/known_hosts");
    expect(args).toContain("BatchMode=yes");
    expect(args).toContain("StrictHostKeyChecking=yes");
    expect(args).toContain("UserKnownHostsFile=/k/known_hosts");
    expect(args.slice(args.indexOf("--") + 1)).toEqual([...REMOTE.integrity]);
    expect(args[args.indexOf("--") - 1]).toBe("talha@203.0.113.7");
    for (const bad of [
      "root@host",
      "-oProxyCommand=x@1.2.3.4",
      "talha@1.2.3.4 id",
      "Talha@1.2.3.4",
    ])
      expect(() => sshArgs(bad, "status", "/k")).toThrow(/ssh target/);
  });

  it("the ssh user is the developer's own admin account, never guessed (KI-132)", () => {
    const admins = adminUsers([
      "infra/host/files/admins/talha.pub",
      "x/badshah.pub",
      "README.md",
      "x/Bad User.pub",
    ]);
    expect(admins).toEqual(["badshah", "talha"]);
    expect(sshTarget(env({ VPS_SSH_USER: "badshah" }), admins, "203.0.113.7")).toBe(
      "badshah@203.0.113.7",
    );
    expect(() => sshTarget(env({}), admins, "203.0.113.7")).toThrow(
      /needs VPS_SSH_USER.*badshah or talha/,
    );
    expect(() => sshTarget(env({ VPS_SSH_USER: "root" }), admins, "203.0.113.7")).toThrow(
      /not a host admin/,
    );
    expect(vpsHost("env:\n  VPS_HOST: 203.0.113.7\n")).toBe("203.0.113.7");
    expect(() => vpsHost("env:\n  VPS_HOST: 300.1.1.1\n")).toThrow(/VPS_HOST/);
    expect(() => vpsHost("nothing here")).toThrow(/VPS_HOST/);
  });

  it("children are spawned without a shell", () => {
    const o = spawnOptions(undefined, 1000);
    expect(o.shell).toBe(false);
    expect(o.timeout).toBe(1000);
    expect(o.killSignal).toBe("SIGKILL");
  });

  it("staging steps run only inside this lane's freeze while parallel mode is on", () => {
    const md = (mode: string, staging: string): string =>
      [
        `Mode: ${mode}`,
        "Landing: free",
        "Main: green",
        `Staging: ${staging}`,
        "",
        "## Lanes",
        "| Lane | Developer | Match | IDs |",
        "|---|---|---|---|",
        "| A | talha.syed | talha | C-200–299 |",
        "| B | Badshah | badeshah | C-300–399 |",
        "",
      ].join("\n");
    expect(freezeCheck(null, "Syedbadeshah76")).toBeNull();
    expect(freezeCheck(md("solo", "open"), "Syedbadeshah76")).toBeNull();
    expect(freezeCheck(md("parallel", "open"), "Syedbadeshah76")).toMatch(/staging freeze/);
    expect(
      freezeCheck(md("parallel", "frozen by talha.syed since t — smoke"), "Syedbadeshah76"),
    ).toMatch(/inside your freeze/);
    expect(
      freezeCheck(md("parallel", "frozen by Badshah since t — P2-16 gate"), "Syedbadeshah76"),
    ).toBeNull();
    expect(freezeCheck(md("parallel", "open"), "someone")).toMatch(/matches no lane/);
  });
});

describe("[P2-16] gate:phase output keeps counts and ids only; secrets never reach a report", () => {
  it("integrity output: summary lines kept, issue details JSON dropped, anything else withheld", () => {
    const id = "0b9c6a8e-1f2d-4c3b-9a7e-5d4c3b2a1f0e";
    const lines = scrubIntegrity(
      [
        "integrity:check: checked 1200 membership(s) in 3.4 s: 1 open issue(s), 1 new, 0 resolved",
        "integrity:check: open gold_mismatch: 1",
        `integrity:check:   gold_mismatch membership/${id} shop ${id} since 2026-12-05T07:00:00.000Z {"expected":720,"actual":700,"email":"a@b.c"}`,
        "integrity:check: FAIL, 1 open issue(s): triage per RUNBOOK §20",
        "DATABASE_URL=postgres://user:pw@db/moz",
        "",
      ].join("\n"),
    );
    expect(lines).toEqual([
      "integrity:check: checked 1200 membership(s) in 3.4 s: 1 open issue(s), 1 new, 0 resolved",
      "integrity:check: open gold_mismatch: 1",
      `integrity:check:   gold_mismatch membership ${id} ${id} 2026-12-05T07:00:00.000Z`,
      "integrity:check: FAIL, 1 open issue(s): triage per RUNBOOK §20",
      "[1 other line(s) withheld]",
    ]);
    expect(lines.join("\n")).not.toMatch(/email|postgres|720/);
  });

  it("cookies, authorization headers and the basic-auth secret are scrubbed", () => {
    const b64 = Buffer.from(`moz:${PASSWORD}`).toString("base64");
    const text = [
      `Authorization: Basic ${b64}`,
      "Set-Cookie: __Host-moz_session=abc.def; Path=/; Secure",
      `{"cookie":"__Host-moz_session=abc\\"def","ok":1}`,
      `the password ${PASSWORD} leaked`,
    ].join("\n");
    const s = scrubSecrets(text, [PASSWORD, b64, "ab"]);
    expect(s).not.toContain(PASSWORD);
    expect(s).not.toContain(b64);
    expect(s).not.toContain("abc.def");
    expect(s).not.toContain('abc\\"def');
    expect(s).toContain('"ok":1');
    expect(s).toContain("Set-Cookie: [scrubbed]");
  });

  it("deploy status, the System page card and gh run lists are parsed defensively", () => {
    expect(parseDeployStatus(`current: ${SHA_N}\nprevious: ${SHA_PREV}\n`)).toEqual({
      current: SHA_N,
      previous: SHA_PREV,
    });
    expect(parseDeployStatus("current: HEAD\n")).toEqual({ current: null, previous: null });
    expect(systemIntegrity('<div data-testid="integrity-card"><p>No open issues.</p></div>')).toBe(
      0,
    );
    expect(
      systemIntegrity('<div data-testid="integrity-card"><p>3<!-- --> open issues</p></div>'),
    ).toBe(3);
    expect(systemIntegrity("<main>sign in</main>")).toBeNull();
    const since = Date.parse("2026-12-06T10:00:00Z");
    const run = (databaseId: number, createdAt: string, over: Record<string, unknown> = {}) => ({
      databaseId,
      createdAt,
      status: "queued",
      conclusion: null,
      headBranch: "main",
      displayTitle: "Deploy",
      event: "workflow_dispatch",
      ...over,
    });
    const rows = JSON.stringify([
      run(3, "2026-12-06T10:00:20Z"),
      run(2, "2026-12-06T09:59:50Z"),
      run(1, "2026-12-06T09:00:00Z", { status: "completed", conclusion: "success" }),
    ]);
    expect(pickDispatchedRun(rows, since)).toBe(2); // within the 15 s clock slack, oldest first
    expect(pickDispatchedRun("[]", since)).toBeNull();
    expect(pickDispatchedRun("not json", since)).toBeNull();
    expect(pickDispatchedRun('{"databaseId":1}', since)).toBeNull();
  });

  it("[P2-16] security review S3: the dispatched run must be our own (user, main, Deploy, not production)", () => {
    const since = Date.parse("2026-12-06T10:00:00Z");
    const at = "2026-12-06T10:00:05Z";
    const base = {
      createdAt: at,
      status: "queued",
      conclusion: null,
      headBranch: "main",
      displayTitle: "Deploy",
      event: "workflow_dispatch",
    };
    const pick = (...rows: Record<string, unknown>[]) =>
      pickDispatchedRun(JSON.stringify(rows), since);
    // Same minute, but another branch, another event, a title naming production, or no fields: never ours.
    expect(pick({ ...base, databaseId: 4, headBranch: "wip/x" })).toBeNull();
    expect(pick({ ...base, databaseId: 4, event: "push" })).toBeNull();
    expect(pick({ ...base, databaseId: 4, displayTitle: "Deploy production a1b2c3d" })).toBeNull();
    expect(pick({ databaseId: 4, createdAt: at, status: "queued", conclusion: null })).toBeNull();
    // A title that names staging (a future run-name) is still ours.
    expect(pick({ ...base, databaseId: 5, displayTitle: "Deploy staging a1b2c3d" })).toBe(5);
    expect(pick({ ...base, databaseId: 6, headBranch: "wip/x" }, { ...base, databaseId: 7 })).toBe(
      7,
    );

    // The list asks GitHub for this user's dispatches of main only, with the fields matched above.
    const args = deployRunsArgs("octo-cat");
    expect(args[args.indexOf("--user") + 1]).toBe("octo-cat");
    expect(args[args.indexOf("--branch") + 1]).toBe("main");
    expect(args[args.indexOf("--event") + 1]).toBe("workflow_dispatch");
    expect(args[args.indexOf("--json") + 1]?.split(",")).toEqual(
      expect.arrayContaining(["headBranch", "displayTitle", "event", "databaseId", "createdAt"]),
    );
    expect(deployRunsArgs(null)).not.toContain("--user");
    // `gh api user --jq .login` output: a valid login or nothing (never an argument injection).
    expect(ghLogin("octo-cat\n")).toBe("octo-cat");
    expect(ghLogin("--repo=evil")).toBeNull();
    expect(ghLogin('{"status":"completed"}')).toBeNull();
    expect(ghLogin("")).toBeNull();
  });

  it("queue-lag lines round-trip; a reading without the max line is unreadable", () => {
    const lines = formatQueueLag([
      { name: "mail", waiting: 2, active: 1, delayed: 0, failed: 0, lagSec: 4.7 },
      { name: "push", waiting: -1, active: Number.NaN, delayed: 3, failed: 1, lagSec: 12 },
    ]);
    expect(lines).toEqual([
      "queue-lag: mail waiting 2 active 1 delayed 0 failed 0 lagSec 4",
      "queue-lag: push waiting 0 active 0 delayed 3 failed 1 lagSec 12",
      "queue-lag: max 12",
    ]);
    expect(parseQueueLag(lines.join("\n"))).toBe(12);
    expect(formatQueueLag([])).toEqual(["queue-lag: max 0"]);
    expect(parseQueueLag("connection refused")).toBeNull();
    expect(parseQueueLag("queue-lag: max -1")).toBeNull();
  });

  it("ZAP: pinned by digest, https only, basic auth from a host-scoped env file", () => {
    expect(ZAP_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
    const args = zapArgs(out, "/tmp/zap.env", "https://staging.example.test/some/path");
    expect(args).toContain(ZAP_IMAGE);
    expect(args[args.indexOf("-t") + 1]).toBe("https://staging.example.test");
    expect(args).not.toContain(PASSWORD);
    expect(() => zapArgs(out, "/tmp/zap.env", "http://staging.example.test")).toThrow(/https/);
    // S2: ZAP runs as the caller's uid:gid, so the report folder stays 0700; its home is the container's /tmp.
    const asMe = zapArgs(out, "/tmp/zap.env", "https://staging.example.test", {
      uid: 501,
      gid: 20,
    });
    expect(asMe[asMe.indexOf("--user") + 1]).toBe("501:20");
    expect(asMe.indexOf("--user")).toBeLessThan(asMe.indexOf(ZAP_IMAGE));
    expect(asMe[asMe.indexOf("-z") + 1]).toBe("-dir /tmp/zap-home");
    expect(asMe.indexOf("-z")).toBeGreaterThan(asMe.indexOf(ZAP_IMAGE));
    const file = zapEnvFile("https://staging.example.test", { user: "moz", password: PASSWORD });
    expect(file).toContain("ZAP_AUTH_HEADER_SITE=staging.example.test");
    expect(file).toContain(
      `ZAP_AUTH_HEADER_VALUE=Basic ${Buffer.from(`moz:${PASSWORD}`).toString("base64")}`,
    );
    expect(stagingMissing(env({}))).toMatch(/STAGING_URL/);
    expect(stagingMissing(env({ STAGING_URL: "https://staging.mozrewards.com" }))).toMatch(
      /BASIC_AUTH/,
    );
    expect(stagingMissing(ENV)).toBeNull();
  });

  it("[P2-16] STAGING_URL is pinned to the staging host from infra/deploy/staging.env (security review S1)", () => {
    const pinned = pinnedStagingHost(
      readFileSync(path.join("infra", "deploy", "staging.env"), "utf8"),
    );
    expect(pinned).toBe("staging.mozrewards.com");
    expect(() => {
      assertStagingUrl("https://staging.mozrewards.com/", pinned);
    }).not.toThrow();
    const refused: [string, RegExp][] = [
      ["https://mozrewards.com", /apex/],
      ["https://production.mozrewards.com", /production/],
      ["https://app.mozrewards.com", /host must be staging\.mozrewards\.com/],
      ["http://staging.mozrewards.com", /https/],
      ["https://staging.mozrewards.com.evil.test", /host must be/],
      ["https://staging-mozrewards.com.evil.test", /host must be/],
      ["https://staging.mozrewards.com@evil.example.com", /host must be|credentials/],
      ["https://user:pw@staging.mozrewards.com", /credentials/],
      ["https://staging.mozrewards.com:8443", /port/],
      ["not a url", /not a URL/],
    ];
    for (const [url, why] of refused)
      expect(() => {
        assertStagingUrl(url, pinned);
      }, url).toThrow(why);
    // The gate's own check: a refused URL blocks every staging step before anything runs.
    const withAuth = (url: string): NodeJS.ProcessEnv => env({ ...ENV, STAGING_URL: url });
    expect(stagingMissing(withAuth("https://mozrewards.com"))).toMatch(/refused/);
    expect(stagingMissing(withAuth("http://staging.mozrewards.com"))).toMatch(/https/);
    expect(stagingMissing(withAuth("https://staging.example.test"))).toMatch(/host must be/);
    expect(stagingMissing(ENV, () => "staging.example.test")).toMatch(/host must be/);
    // A pinned host that is production or an apex is itself refused.
    expect(() => pinnedStagingHost("APP_HOST=mozrewards.com\n")).toThrow(/staging subdomain/);
    expect(() => pinnedStagingHost("APP_HOST=app.mozrewards.com\n")).toThrow(/staging subdomain/);
    expect(() => pinnedStagingHost("APP_HOST=production.mozrewards.com\n")).toThrow(
      /staging subdomain/,
    );
    expect(() => pinnedStagingHost("APP_URL=https://x\n")).toThrow(/APP_HOST not found/);
  });
});

describe("[P2-16] gate:phase staging steps: verdicts", () => {
  it("ZAP: exit 0 passes; a FAIL-level alert is red; the env file is 0600 and removed; reports scrubbed", async () => {
    let envFile = "";
    let mode = 0;
    let dirMode = 0;
    let user = "";
    const { deps: d } = deps((c) => {
      envFile = c.args[c.args.indexOf("--env-file") + 1] ?? "";
      mode = statSync(envFile).mode & 0o777;
      user = c.args[c.args.indexOf("--user") + 1] ?? "";
      const dir = (c.args[c.args.indexOf("-v") + 1] ?? "").split(":/zap/wrk")[0] ?? "";
      dirMode = statSync(dir).mode & 0o777;
      writeFileSync(
        path.join(dir, "zap-report.html"),
        `<p>Authorization: Basic xyz ${PASSWORD}</p>`,
      );
      return ok("FAIL-NEW: 0\tWARN-NEW: 2", 0);
    });
    const pass = await zapStep(d);
    expect(pass.status).toBe("pass");
    expect(mode).toBe(0o600);
    // S2: the report folder is never opened to everyone; ZAP writes there as this user.
    expect(dirMode).toBe(0o700);
    expect(user).toBe(`${String(process.getuid?.())}:${String(process.getgid?.())}`);
    expect(existsSync(envFile)).toBe(false);
    expect(readFileSync(path.join(out, "zap", "zap-report.html"), "utf8")).not.toContain(PASSWORD);

    const { deps: red } = deps(() => ok("FAIL-NEW: 2\tWARN-NEW: 0", 1));
    const fail = await zapStep(red);
    expect(fail.status).toBe("fail");
    expect(fail.note).toMatch(/2 FAIL-level alert/);

    const { deps: none, calls } = deps(() => ok());
    const nv = await zapStep({ ...none, env: env({}) });
    expect(nv.status).toBe("not-verified");
    expect(calls).toEqual([]);
  });

  it("reconciliation: clean CLI + clean System page pass; lock, ssh failure and FAIL are red; no cookie is not verified", async () => {
    const clean = "integrity:check: PASS, no open issues\n";
    const cookieFile = path.join(out, "cookie");
    writeFileSync(cookieFile, "__Host-moz_session=abc\n");
    const page = (body: string, status = 200) =>
      (() => Promise.resolve(new Response(body, { status }))) as unknown as typeof fetch;

    const { deps: a, calls } = deps(() => ok(clean));
    const noCookie = await reconciliationStep(a);
    expect(noCookie.status).toBe("not-verified");
    expect(noCookie.note).toMatch(/ADMIN_COOKIE_FILE/);
    expect(calls[0]?.file).toBe("ssh");
    expect(remoteOf(calls[0] as Call)).toBe(REMOTE.integrity.join(" "));

    const withCookie: NodeJS.ProcessEnv = { ...ENV, ADMIN_COOKIE_FILE: cookieFile };
    const cleanPage = '<div data-testid="integrity-card">No open issues.</div>';
    const { deps: b } = deps(() => ok(clean), { env: withCookie, fetch: page(cleanPage) });
    expect((await reconciliationStep(b)).status).toBe("pass");

    const dirty = '<div data-testid="integrity-card">2 open issues</div>';
    const { deps: c } = deps(() => ok(clean), { env: withCookie, fetch: page(dirty) });
    expect((await reconciliationStep(c)).note).toMatch(/2 open issue/);

    const { deps: e } = deps(() => ok(clean), { env: withCookie, fetch: page("", 302) });
    expect((await reconciliationStep(e)).status).toBe("not-verified");

    for (const [code, note] of [
      [3, /held the lock/],
      [255, /ssh failed.*KI-132/],
      [1, /FAIL, 1 open/],
    ] as const) {
      const { deps: f } = deps(() =>
        ok("integrity:check: FAIL, 1 open issue(s): triage per RUNBOOK §20", code),
      );
      const r = await reconciliationStep(f);
      expect(r.status).toBe("fail");
      expect(r.note).toMatch(note);
    }

    const { deps: g, calls: none } = deps(() => ok(clean), {
      target: () => {
        throw new Error("needs VPS_SSH_USER");
      },
    });
    expect((await reconciliationStep(g)).status).toBe("not-verified");
    expect(none).toEqual([]);
    expect(readFileSync(path.join(out, "reconciliation.log"), "utf8")).not.toContain("abc");
  });

  it("rollback: deploys N-1, then N, both smoked; N is put back even when the N-1 leg fails", async () => {
    let current = SHA_N;
    const fetchOk = (() => Promise.resolve(new Response("ok"))) as unknown as typeof fetch;
    const host =
      (failSha: string | null) =>
      (c: Call): RunResult => {
        if (c.file === "ssh") return ok(`current: ${current}\nprevious: ${SHA_PREV}\n`);
        if (c.args[0] === "api") return ok("octo-cat\n");
        if (c.args[0] === "workflow") {
          const sha = c.args.find((a) => a.startsWith("sha="))?.slice(4) ?? "";
          if (sha !== failSha) current = sha;
          return ok();
        }
        if (c.args[1] === "list")
          return ok(
            JSON.stringify([
              {
                databaseId: 7,
                createdAt: new Date(2_000_000_000_000).toISOString(),
                status: "queued",
                conclusion: null,
                headBranch: "main",
                displayTitle: "Deploy",
                event: "workflow_dispatch",
              },
            ]),
          );
        return ok(JSON.stringify({ status: "completed", conclusion: "success" }));
      };
    const { deps: d, calls } = deps(host(null), { fetch: fetchOk, now: () => 1_999_999_999_000 });
    const r = await rollbackStep(d);
    expect(r.status).toBe("pass");
    const dispatched = calls.filter((c) => c.args[0] === "workflow").map((c) => c.args.at(-1));
    expect(dispatched).toEqual([`sha=${SHA_PREV}`, `sha=${SHA_N}`]);
    // S3: the run list asks only for this user's dispatches.
    const lists = calls.filter((c) => c.args[1] === "list");
    expect(lists.length).toBeGreaterThan(0);
    for (const l of lists) expect(l.args[l.args.indexOf("--user") + 1]).toBe("octo-cat");
    const record = JSON.parse(readFileSync(path.join(out, "rollback.json"), "utf8")) as {
      n: string;
      nMinus1: string;
      errors: string[];
    };
    expect(record).toMatchObject({ n: SHA_N, nMinus1: SHA_PREV, errors: [] });

    current = SHA_N;
    const { deps: f, calls: fc } = deps(host(SHA_PREV), {
      fetch: fetchOk,
      now: () => 1_999_999_999_000,
    });
    const failed = await rollbackStep(f);
    expect(failed.status).toBe("fail");
    expect(failed.note).toMatch(/expected b{40}/);
    expect(fc.filter((c) => c.args[0] === "workflow").map((c) => c.args.at(-1))).toEqual([
      `sha=${SHA_PREV}`,
      `sha=${SHA_N}`,
    ]);

    const { deps: g } = deps(() => ok(`current: ${SHA_N}\n`));
    expect((await rollbackStep(g)).status).toBe("not-verified");
  });

  it("k6: thresholds met and lag under the limit pass; lag at the limit, a k6 failure or skipped flows don't", async () => {
    const run = (
      k6Code: number,
      lag: string,
      k6Out = `k6-flows-skipped: none\nk6-claims: ok 3 refused 9 failed 0\n${PROVEN_P4}`,
    ) => deps((c) => (c.file === "ssh" ? ok(lag) : ok(k6Out, k6Code)));
    const opts = { vus: "5", duration: "1m", sampleMs: 0, maxLagSec: 30 };
    const k6 = { file: "k6", args: ["run", "tests/load/smoke.js"] };

    const { deps: a, calls } = run(0, "queue-lag: max 4");
    const pass = await k6Step(a, k6, opts);
    expect(pass.status).toBe("pass");
    // P3-14 step K (review LOW 3): the claim counts are evidence, in the note and in k6-smoke.log.
    expect(pass.note).toMatch(/claims ok 3 refused 9 failed 0/);
    expect(readFileSync(path.join(out, "k6-smoke.log"), "utf8")).toMatch(
      /k6-claims: ok 3 refused 9 failed 0/,
    );
    const k6Call = calls.find((c) => c.file === "k6");
    expect(k6Call?.env).toMatchObject({ BASE_URL: ENV.STAGING_URL, VUS: "5", DURATION: "1m" });
    expect(k6Call?.args).not.toContain(PASSWORD);
    expect(calls.filter((c) => c.file === "ssh").length).toBeGreaterThanOrEqual(2);

    expect((await k6Step(run(0, "queue-lag: max 30").deps, k6, opts)).note).toMatch(/≥ 30 s/);
    expect((await k6Step(run(99, "queue-lag: max 1").deps, k6, opts)).status).toBe("fail");
    expect((await k6Step(run(0, "ssh: refused").deps, k6, opts)).note).toMatch(/never read/);
    const skipped = await k6Step(
      run(0, "queue-lag: max 1", "k6-flows-skipped: wallet,approve").deps,
      k6,
      opts,
    );
    expect(skipped.status).toBe("not-verified");
    expect(skipped.note).toMatch(/wallet,approve/);
    // The queue-lag CLI prints with console.warn: its lines arrive on the ssh stderr (P2-16 step I).
    const onStderr = deps((c) =>
      c.file === "ssh"
        ? { code: 0, stdout: "", stderr: "queue-lag: max 7", seconds: 0 }
        : ok(`k6-flows-skipped: none\nk6-claims: ok 1 refused 0 failed 0\n${PROVEN_P4}`),
    );
    expect((await k6Step(onStderr.deps, k6, opts)).status).toBe("pass");
    expect((await k6Step(run(0, "queue-lag: max 1").deps, k6, opts)).status).toBe("pass");
    expect((await k6Step({ ...run(0, "").deps, env: env({}) }, k6, opts)).status).toBe(
      "not-verified",
    );
  });

  it("[P4-10] k6: a reveal or game flow that met only refusals (or printed no line) is NOT VERIFIED; all proven passes", async () => {
    const run = (k6Out: string) =>
      deps((c) => (c.file === "ssh" ? ok("queue-lag: max 1") : ok(k6Out, 0))).deps;
    const opts = { vus: "5", duration: "1m", sampleMs: 0, maxLagSec: 30 };
    const k6 = { file: "k6", args: ["run", "tests/load/smoke.js"] };
    const claims = "k6-flows-skipped: none\nk6-claims: ok 4 refused 1 failed 0";
    const all = await k6Step(run(`${claims}\n${PROVEN_P4}`), k6, opts);
    expect(all.status).toBe("pass");
    expect(all.note).toMatch(
      /claims ok 4 refused 1 failed 0; reveals ok 7 refused 90 failed 0; games ok 12 refused 0 failed 0/,
    );
    expect(readFileSync(path.join(out, "k6-smoke.log"), "utf8")).toMatch(
      /k6-reveals: ok 7 refused 90 failed 0\nk6-games: ok 12 refused 0 failed 0/,
    );
    const refusedOnly = await k6Step(
      run(`${claims}\nk6-reveals: ok 0 refused 400 failed 0\nk6-games: ok 12 refused 0 failed 0`),
      k6,
      opts,
    );
    expect(refusedOnly.status).toBe("not-verified");
    expect(refusedOnly.note).toMatch(/no successful reveal \(/);
    const noGames = await k6Step(run(`${claims}\nk6-reveals: ok 3 refused 0 failed 0`), k6, opts);
    expect(noGames.status).toBe("not-verified");
    expect(noGames.note).toMatch(/no successful game \(.*; games missing\)$/);
  });

  it("[P3-14] k6: claims ran but none succeeded (or no claims line) is NOT VERIFIED, never a pass", async () => {
    const run = (k6Out: string) =>
      deps((c) => (c.file === "ssh" ? ok("queue-lag: max 1") : ok(k6Out, 0))).deps;
    const opts = { vus: "5", duration: "1m", sampleMs: 0, maxLagSec: 30 };
    const k6 = { file: "k6", args: ["run", "tests/load/smoke.js"] };
    const none = await k6Step(
      run(`k6-flows-skipped: none\nk6-claims: ok 0 refused 50 failed 0\n${PROVEN_P4}`),
      k6,
      opts,
    );
    expect(none.status).toBe("not-verified");
    expect(none.note).toMatch(/no successful claim/);
    expect((await k6Step(run("k6-flows-skipped: none"), k6, opts)).status).toBe("not-verified");
    // A skipped claim flow is already named as skipped.
    const skipped = await k6Step(
      run("k6-flows-skipped: claim\nk6-claims: ok 0 refused 0 failed 0"),
      k6,
      opts,
    );
    expect(skipped.status).toBe("not-verified");
    expect(skipped.note).toMatch(/flows not run: claim/);
  });

  it("[P2-16] reconciliation: a redirect from /admin/system names where it went (path only), never the cookie", async () => {
    const clean = "integrity:check: PASS, no open issues\n";
    const cookieFile = path.join(out, "cookie");
    writeFileSync(cookieFile, "__Host-moz.session_token=abc.sig\n");
    const withCookie: NodeJS.ProcessEnv = { ...ENV, ADMIN_COOKIE_FILE: cookieFile };
    const redirect = (location: string) =>
      (() =>
        Promise.resolve(
          new Response(null, { status: 307, headers: { Location: location } }),
        )) as unknown as typeof fetch;
    for (const [location, note] of [
      [
        "/staff/sign-in?returnTo=%2Fadmin%2Fsystem",
        /HTTP 307 → \/staff\/sign-in \(no valid admin session/,
      ],
      ["/staff/security", /HTTP 307 → \/staff\/security \(signed in without two-step/],
      ["https://elsewhere.example/x?t=1", /HTTP 307 → external/],
    ] as const) {
      const { deps: d } = deps(() => ok(clean), { env: withCookie, fetch: redirect(location) });
      const r = await reconciliationStep(d);
      expect(r.status).toBe("not-verified");
      expect(r.note).toMatch(note);
      const log = readFileSync(path.join(out, "reconciliation.log"), "utf8");
      expect(log).toMatch(note);
      expect(log).not.toMatch(/returnTo|abc|t=1/);
    }
  });

  it("[P2-16] rollback: a deploy run that fails says it failed before switching traffic (N kept serving)", async () => {
    const host = (c: Call): RunResult => {
      if (c.file === "ssh") return ok(`current: ${SHA_N}\nprevious: ${SHA_PREV}\n`);
      if (c.args[0] === "workflow") return ok();
      if (c.args[1] === "list")
        return ok(
          JSON.stringify([
            {
              databaseId: 7,
              createdAt: new Date(2_000_000_000_000).toISOString(),
              status: "queued",
              conclusion: null,
              headBranch: "main",
              displayTitle: "Deploy",
              event: "workflow_dispatch",
            },
          ]),
        );
      return ok(JSON.stringify({ status: "completed", conclusion: "failure" }));
    };
    const { deps: d } = deps(host, { now: () => 1_999_999_999_000 });
    const r = await rollbackStep(d);
    expect(r.status).toBe("fail");
    expect(r.note).toMatch(/deploy run 7 failure; staging still runs a{7}/);
    const record = JSON.parse(readFileSync(path.join(out, "rollback.json"), "utf8")) as {
      errors: string[];
    };
    expect(record.errors[0]).toMatch(/staging still runs a{40}/);
  });

  it("[PX-03] rollback: a dispatched deploy that skips (staging deploys paused for a demo) fails clearly, never as good", async () => {
    const host = (c: Call): RunResult => {
      if (c.file === "ssh") return ok(`current: ${SHA_N}\nprevious: ${SHA_PREV}\n`);
      if (c.args[0] === "workflow") return ok();
      if (c.args[1] === "list")
        return ok(
          JSON.stringify([
            {
              databaseId: 8,
              createdAt: new Date(2_000_000_000_000).toISOString(),
              status: "completed",
              conclusion: "skipped",
              headBranch: "main",
              displayTitle: "Deploy",
              event: "workflow_dispatch",
            },
          ]),
        );
      return ok(JSON.stringify({ status: "completed", conclusion: "skipped" }));
    };
    const { deps: d } = deps(host, { now: () => 1_999_999_999_000 });
    const r = await rollbackStep(d);
    expect(r.status).toBe("fail");
    expect(r.note).toMatch(
      /deploy run 8 skipped: staging deploys are paused \(STAGING_DEPLOY_PAUSED/,
    );
    expect(r.note).toMatch(/pnpm parallel demo end/);
  });

  it("[P2-16] k6: failure lines are tallied into the log and the note; at most 20 kept per flow", async () => {
    const line = (rest: string) => `time="t" level=info msg="k6-fail ${rest}" source=console`;
    const k6Out = [
      "k6-flows-skipped: none",
      ...Array.from({ length: 30 }, () => line("flow=shop-landing status=429")),
      line("flow=approve status=200 code=UNAVAILABLE"),
      line("flow=admin-shops status=307 to=/staff/sign-in"),
    ].join("\n");
    const { deps: d } = deps((c) => (c.file === "ssh" ? ok("queue-lag: max 1") : ok(k6Out, 99)));
    const r = await k6Step(
      d,
      { file: "k6", args: [] },
      { vus: "5", duration: "1m", sampleMs: 0, maxLagSec: 30 },
    );
    expect(r.status).toBe("fail");
    expect(r.note).toMatch(/30 × flow=shop-landing status=429/);
    const log = readFileSync(path.join(out, "k6-smoke.log"), "utf8");
    expect(log).toContain("failures by flow and status (32):");
    expect(log).toContain("1 × flow=admin-shops status=307 to=/staff/sign-in");
    expect(
      log.split("\n").filter((l) => l.includes('msg="k6-fail flow=shop-landing')),
    ).toHaveLength(20);
  });
});
