/**
 * Self-tests for the gate scripts' failure paths (P0-14, TESTING §7: gates ship negative fixtures and are
 * shown failing). Pure parts only; the end-to-end runs are evidenced in SESSION_LOG.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  boundedLevel,
  level,
  mapLimit,
  mapLimitWithin,
  minutesFromBilling,
  minutesFromJobs,
  needsMinutes,
  timeBoxMs,
} from "./ci-usage";
import { buildFingerprint } from "./e2e";
import {
  cpuSkips,
  e2eInContainer,
  fullE2eArgs,
  GATE_PHASE_E2E_WORKERS,
  phaseNumber,
  requireAll,
  runPhaseSteps,
  SMOKE,
  stagingSteps,
  type PhaseStep,
} from "./gate-phase";
import { checkParts, grepFor, nextUntickedTask, resolveTaskIds } from "./gate-task";
import {
  assertShellSafe,
  parsePlaywrightReport,
  parseVitestReport,
  runSteps,
  summarise,
  treeState,
  treeStep,
  type StepResult,
} from "./lib/gate";
import { NO_VERDICT } from "../tests/e2e/support/cpu-throttle";

const tmp = (name: string, body: string): string => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "gate-")), name);
  writeFileSync(file, body);
  return file;
};
const pass = (name: string): StepResult => ({ name, status: "pass", seconds: 0 });
const fail = (name: string): StepResult => ({ name, status: "fail", seconds: 0, note: "boom" });

describe("[P0-14] gate reports", () => {
  it("treats a missing or malformed test report as no result (the step then fails)", () => {
    expect(parseVitestReport(path.join(tmpdir(), "does-not-exist.json"))).toBeNull();
    expect(parseVitestReport(tmp("v.json", "{not json"))).toBeNull();
    expect(parsePlaywrightReport(tmp("p.json", "{}"))).toBeNull();
  });

  it("reads Vitest and Playwright counts, keeping flaky separate", () => {
    const v = tmp(
      "v.json",
      JSON.stringify({ numPassedTests: 9, numFailedTests: 1, numPendingTests: 2, numTodoTests: 1 }),
    );
    expect(parseVitestReport(v)).toEqual({ passed: 9, failed: 1, skipped: 3, flaky: 0 });
    const p = tmp(
      "p.json",
      JSON.stringify({ stats: { expected: 5, unexpected: 0, flaky: 1, skipped: 2 } }),
    );
    expect(parsePlaywrightReport(p)).toEqual({ passed: 5, failed: 0, skipped: 2, flaky: 1 });
  });
});

describe("[P0-14] gate runner", () => {
  it("stops at the first failing step and lists the rest as not run", () => {
    const third = vi.fn(() => pass("c"));
    const { results, skipped } = runSteps([
      { name: "a", run: () => pass("a") },
      { name: "b", run: () => fail("b") },
      { name: "c", run: third },
    ]);
    expect(results.map((r) => r.status)).toEqual(["pass", "fail"]);
    expect(skipped).toEqual(["c"]);
    expect(third).not.toHaveBeenCalled();
  });

  it("exits 1 on a failure, a NOT VERIFIED step or an unrun step; 0 only when all passed", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(summarise("t", [pass("a"), pass("b")])).toBe(0);
    expect(summarise("t", [pass("a"), fail("b")])).toBe(1);
    expect(summarise("t", [{ name: "x", status: "not-verified", seconds: 0 }])).toBe(1);
    expect(summarise("t", [pass("a")], ["b"])).toBe(1);
  });

  it("refuses shell metacharacters in arguments that would go through cmd.exe, and allows the gate's own", () => {
    expect(() => {
      assertShellSafe([
        "exec",
        "vitest",
        "--project=integration",
        String.raw`--outputFile.json=.artifacts\gate\int.json`,
        "check:bundle",
        "@scope/pkg",
      ]);
    }).not.toThrow();
    for (const bad of ["a & calc", "x|y", "$(id)", "a;b", "%PATH%", "a b", "^", "x>y", ""])
      expect(() => {
        assertShellSafe(["exec", bad]);
      }).toThrow(/refusing a shell argument/);
  });

  it("fails when the working tree changed during the gate", () => {
    const now = treeState();
    expect(treeStep(now).status).toBe("pass");
    expect(treeStep(`${now}?? stray-file-the-gate-left.txt\n`).status).toBe("fail");
  });
});

describe("[P0-14] gate:task inputs", () => {
  it("mirrors `pnpm check` part by part and refuses a part it can't mirror", () => {
    expect(
      checkParts("pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:unit"),
    ).toEqual(["typecheck", "lint", "format:check", "test:unit"]);
    expect(() => checkParts("pnpm typecheck && eslint .")).toThrow(/can't mirror/);
  });

  it("takes task IDs from arguments, then unpushed commits, then the next unticked task", () => {
    const phases = "- [x] P0-17 · Test infra\n- [ ] P0-14 · CI pipeline\n- [ ] P0-19 · Auth";
    expect(nextUntickedTask(phases)).toBe("P0-14");
    expect(resolveTaskIds(["P0-19"], "feat: x (P0-14)", phases)).toEqual({
      ids: ["P0-19"],
      source: "arguments",
    });
    expect(resolveTaskIds([], "feat(ci): gates (P0-14)\n\nfix: y [P0-19]", phases).ids).toEqual([
      "P0-14",
      "P0-19",
    ]);
    expect(resolveTaskIds([], "chore: tidy", phases)).toEqual({
      ids: ["P0-14"],
      source: "next unticked task in PHASES.md",
    });
    expect(resolveTaskIds([], "", "- [x] P0-01 · done").ids).toEqual([]);
  });

  it("knows design-phase task IDs (PD-nn) in arguments, commits and PHASES.md", () => {
    const phases = "- [x] PD-01 · Parity harness\n- [ ] PD-02 · Tokens\n- [ ] P1-10 · Next";
    expect(nextUntickedTask(phases)).toBe("PD-02");
    expect(resolveTaskIds(["PD-01"], "", phases)).toEqual({ ids: ["PD-01"], source: "arguments" });
    expect(resolveTaskIds([], "feat(PD-01): harness", phases).ids).toEqual(["PD-01"]);
  });

  it("[P3-02b] knows lettered task IDs (P3-02b) in arguments, commits and branches", () => {
    const phases = "- [x] P3-02 · AI help\n- [ ] P3-02b · Review help\n- [ ] P3-13 · Next";
    expect(nextUntickedTask(phases)).toBe("P3-02b");
    expect(resolveTaskIds(["P3-02b"], "", phases)).toEqual({
      ids: ["P3-02b"],
      source: "arguments",
    });
    expect(resolveTaskIds([], "feat(x): y (P3-02b step C)", phases).ids).toEqual(["P3-02b"]);
    expect(resolveTaskIds([], "", phases, "wip/P3-02b").ids).toEqual(["P3-02b"]);
    expect(resolveTaskIds([], "fix: P3-02bx", phases).source).not.toBe("unpushed commits");
    const re = new RegExp(grepFor(["P3-02b"]));
    expect(re.test("[P3-02b] review help")).toBe(true);
    expect(re.test("[P3-02] AI help")).toBe(false);
  });

  it("greps only exact title tags", () => {
    const re = new RegExp(grepFor(["P0-14", "J2"]));
    expect(re.test("[P0-14] production parity › x")).toBe(true);
    expect(re.test("[J2] staff approves")).toBe(true);
    expect(re.test("[P0-140] other")).toBe(false);
    expect(re.test("P0-14 untagged")).toBe(false);
  });
});

describe("[P0-14] gate:phase", () => {
  const step = (name: string, from: number, missing: string | null): PhaseStep => ({
    name,
    from,
    missing: () => missing,
    run: () => pass(name),
  });

  it("reports a step whose tooling is missing as NOT VERIFIED, and skips steps from a later phase", async () => {
    const results = await runPhaseSteps(
      [step("ok", 0, null), step("zap", 0, "tooling not built yet"), step("lighthouse", 1, "P1")],
      0,
    );
    expect(results.map((r) => `${r.name}:${r.status}`)).toEqual(["ok:pass", "zap:not-verified"]);
    expect(phaseNumber("P1-03")).toBe(1);
  });

  it("[P2-16] on a Linux host the E2E steps run in the Linux container (its baselines), on the Mac on the host", () => {
    // P2-16 gate (6 Dec, WSL laptop): host Chromium was compared with the container-made `-linux` baselines
    // (10% of pixels off) and host WebKit + Chromium starved each other (KI-96); gate:task already used the container.
    expect(e2eInContainer("linux")).toBe(true);
    expect(e2eInContainer("darwin")).toBe(false);
    expect(e2eInContainer("win32")).toBe(false);
  });

  it("[P4-10] the 5-project E2E step runs on 3 workers (KI-77: the Mac's default pool reached load ~31 on 10 cores)", () => {
    expect(fullE2eArgs()).toEqual(["--workers", String(GATE_PHASE_E2E_WORKERS)]);
    expect(GATE_PHASE_E2E_WORKERS).toBe(3);
  });

  it("[P2-16] --part local runs only local steps, --part staging only staging ones; no part runs both", async () => {
    const staged: PhaseStep = {
      ...step("zap", 0, null),
      part: "staging",
      run: async () => pass("zap"),
    };
    const list = [step("unit", 0, null), staged];
    const names = async (part?: "local" | "staging") =>
      (await runPhaseSteps(list, 2, part)).map((r) => r.name);
    expect(await names("local")).toEqual(["unit"]);
    expect(await names("staging")).toEqual(["zap"]);
    expect(await names()).toEqual(["unit", "zap"]);
  });

  it("[P2-16] the staging part has the four staging steps, each blocked by the same check (inputs, freeze)", async () => {
    const steps = stagingSteps(
      {
        run: () => Promise.reject(new Error("never run")),
        env: {} as unknown as NodeJS.ProcessEnv,
        outDir: ".artifacts/x",
        target: () => "x@1.2.3.4",
        knownHosts: "k",
        fetch: globalThis.fetch,
        now: () => 0,
        sleep: () => Promise.resolve(),
        log: () => undefined,
      },
      () => "staging steps run only inside your freeze",
    );
    expect(steps.map((s) => `${s.name}:${s.part ?? ""}:${String(s.from)}`)).toEqual([
      "k6 smoke (staging):staging:0",
      "ZAP baseline (staging):staging:0",
      "reconciliation clean:staging:0",
      "rollback rehearsal (staging):staging:1",
    ]);
    const results = await runPhaseSteps(steps, 2, "staging");
    expect(results.every((r) => r.status === "not-verified" && r.note?.includes("freeze"))).toBe(
      true,
    );
    expect(SMOKE).toMatchObject({ vus: "200", duration: "5m", maxLagSec: 60 });
  });

  it("never passes a live-provider run that skipped providers (missing keys = NOT VERIFIED)", () => {
    const counts = { passed: 1, failed: 0, skipped: 1, flaky: 0 };
    expect(requireAll({ ...pass("live"), counts }).status).toBe("not-verified");
    expect(requireAll({ ...pass("live"), counts: { ...counts, skipped: 0 } }).status).toBe("pass");
  });
});

describe("[P0-14] ci:usage", () => {
  it("[P1-18] fetches with at most `limit` calls in flight and keeps the input order", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0]);
    expect(peak).toBe(3);
    expect(await mapLimit([], 16, async (n: number) => n)).toEqual([]);
  });

  it("counts only Actions minutes from the billing report", () => {
    expect(
      minutesFromBilling([
        { product: "actions", unitType: "Minutes", quantity: 120 },
        { product: "actions", unitType: "GigabyteHours", quantity: 9 },
        { product: "packages", unitType: "minutes", quantity: 50 },
        { product: "Actions", unitType: "minutes", quantity: 30 },
      ]),
    ).toBe(150);
  });

  it("rounds each finished job up to a whole minute and ignores unfinished jobs", () => {
    expect(
      minutesFromJobs([
        { started_at: "2026-11-09T10:00:00Z", completed_at: "2026-11-09T10:00:01Z" },
        { started_at: "2026-11-09T10:00:00Z", completed_at: "2026-11-09T10:02:00Z" },
        { started_at: "2026-11-09T10:00:00Z", completed_at: null },
      ]),
    ).toBe(3);
  });

  it("warns at 70% and pauses scheduled runs at 80%", () => {
    expect(level(1399, 2000)).toBe("ok");
    expect(level(1400, 2000)).toBe("warn");
    expect(level(1600, 2000)).toBe("pause");
  });

  it("never pauses for a public repository: standard runners are unbilled there (P1-A close)", () => {
    expect(level(2040, 2000, "public")).toBe("ok");
    expect(level(1600, 2000, "private")).toBe("pause");
    expect(level(1600, 2000, "internal")).toBe("pause");
  });

  it("[P2-16] skips the slow minutes estimate for a public repository unless --minutes asks for it (KI-79)", () => {
    expect(needsMinutes("public", [])).toBe(false);
    expect(needsMinutes("public", ["--minutes"])).toBe(true);
    expect(needsMinutes("private", [])).toBe(true);
    expect(needsMinutes("internal", [])).toBe(true);
  });

  it("[P5-13] stops the estimate at its time box and returns only what finished inside it", async () => {
    const wait = (ms: number, signal: AbortSignal) =>
      new Promise<number>((resolve) => {
        const t = setTimeout(() => {
          resolve(ms);
        }, ms);
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          resolve(-1);
        });
      });
    const started = Date.now();
    const partial = await mapLimitWithin([5, 5, 5, 5, 400, 400, 400, 400], 2, 60, wait);
    expect(Date.now() - started).toBeLessThan(300);
    expect(partial.complete).toBe(false);
    expect(partial.total).toBe(8);
    expect(partial.results).toEqual([5, 5, 5, 5]);

    const whole = await mapLimitWithin([3, 1, 2], 2, 1_000, wait);
    expect([...whole.results].sort()).toEqual([1, 2, 3]);
    expect(whole).toMatchObject({ total: 3, complete: true });
    expect(await mapLimitWithin([], 16, 10, wait)).toEqual({
      results: [],
      total: 0,
      complete: true,
    });
  });

  it("[P5-13] holds the time box even when a call ignores the abort signal", async () => {
    const stuck = () => new Promise<number>(() => {});
    const started = Date.now();
    const r = await mapLimitWithin([1, 2, 3], 3, 50, stuck);
    expect(Date.now() - started).toBeLessThan(300);
    expect(r).toEqual({ results: [], total: 3, complete: false });
  });

  it("[P5-13] raises an unfinished estimate to warn (a partial count is only a lower bound)", () => {
    expect(boundedLevel(100, 2000, "private", true)).toBe("ok");
    expect(boundedLevel(100, 2000, "private", false)).toBe("warn");
    expect(boundedLevel(1400, 2000, "private", false)).toBe("warn");
    // Already past the pause line on the partial count: the full count can only be higher.
    expect(boundedLevel(1600, 2000, "private", false)).toBe("pause");
    expect(boundedLevel(100, 2000, "public", false)).toBe("ok");
  });

  it("[P5-13] keeps the time box inside the budget job's 10 min limit", () => {
    expect(timeBoxMs({})).toBe(6 * 60_000);
    expect(timeBoxMs({ CI_USAGE_TIME_BOX_MS: "90000" })).toBe(90_000);
    for (const bad of ["0", "-5", "abc", "", "600000"])
      expect(timeBoxMs({ CI_USAGE_TIME_BOX_MS: bad })).toBe(6 * 60_000);
  });
});

describe("[P0-14] e2e build reuse", () => {
  it("changes the build fingerprint when the E2E env changes (so a stale build is never reused)", () => {
    const a = buildFingerprint({ APP_ENV: "test" });
    expect(buildFingerprint({ APP_ENV: "test" })).toBe(a);
    expect(buildFingerprint({ APP_ENV: "staging" })).not.toBe(a);
  });

  it("[P3-14] changes the fingerprint with the VAPID marker, so a build without the key is never reused (KI-218)", () => {
    const ephemeral = buildFingerprint({ APP_ENV: "test", E2E_VAPID: "ephemeral" });
    expect(buildFingerprint({ APP_ENV: "test", E2E_VAPID: "none" })).not.toBe(ephemeral);
    expect(
      buildFingerprint({ APP_ENV: "test", E2E_VAPID: "configured:0123456789abcdef" }),
    ).not.toBe(ephemeral);
  });
});

describe("[P0-14] gate child environment", () => {
  it("never passes NODE_ENV from .env.local to the suites it runs", async () => {
    const { childEnv } = await import("./lib/gate");
    const env = childEnv({
      NODE_ENV: "development",
      APP_ENV: "test",
    } as unknown as NodeJS.ProcessEnv);
    expect(env.NODE_ENV).toBeUndefined();
    expect(env.APP_ENV).toBe("test");
  });
});

describe("[P0-14] gate:phase never passes without a frame-rate verdict (PD-A close review M2)", () => {
  const report = (descriptions: string[]) => ({
    suites: [
      {
        specs: [
          {
            title: "fx",
            tests: descriptions.map((d) => ({
              annotations: [{ type: "skip", description: d }],
              results: [{ status: "skipped", annotations: [] }],
            })),
          },
        ],
        suites: [],
      },
    ],
  });

  it("[P0-14] counts throttled specs the host skipped as too slow, not other skips", () => {
    expect(cpuSkips(report([`host CPU score 8780 …: ${NO_VERDICT}, CI measures it`]))).toBe(1);
    expect(cpuSkips(report(["CPU throttling is a Chromium DevTools feature"]))).toBe(0);
    expect(cpuSkips(report([]))).toBe(0);
    expect(cpuSkips(null)).toBe(0);
  });
});
