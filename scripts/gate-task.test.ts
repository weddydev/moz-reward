import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CI_WEBKIT_PROJECTS,
  GATE_LINUX_PROJECTS,
  nativeWindowsWarning,
  nextUntickedTask,
  perfE2eArgs,
  resolveTaskIds,
  linuxArgs,
  taskE2eArgs,
} from "./gate-task";

const projectsIn = (args: string[]): string[] =>
  args.flatMap((a, i) => (args[i - 1] === "--project" ? [a] : []));

describe("[P0-14] gate:task E2E runs where CI runs it (process change, 22 Nov)", () => {
  it("[P0-14] the task's specs run on the three Chromium projects, in the Linux container", () => {
    expect([...GATE_LINUX_PROJECTS]).toEqual(["chromium", "pixel7", "desktop1440"]);
    const args = taskE2eArgs(["PD-03"], GATE_LINUX_PROJECTS);
    expect(projectsIn(args)).toEqual(["chromium", "pixel7", "desktop1440"]);
    expect(args).toContain("--grep");
    expect(args).toContain("--pass-with-no-tests");
  });

  it("[P0-14] the WebKit projects run on CI for every push instead: together, all five projects every time", () => {
    // A laptop's WebKit is not evidence (Windows: DECISIONS 12 Nov; Linux in a laptop's Docker VM: ~1 frame/s
    // after a load, 21 Nov). CI's Linux WebKit is, and main only takes commits CI passed (DECISIONS 22 Nov).
    expect([...CI_WEBKIT_PROJECTS]).toEqual(["webkit", "iphone14"]);
    expect([...GATE_LINUX_PROJECTS, ...CI_WEBKIT_PROJECTS].sort()).toEqual(
      ["chromium", "desktop1440", "iphone14", "pixel7", "webkit"].sort(),
    );
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toMatch(/pnpm e2e:ci-webkit/);
    // The WebKit job installs WebKit, and Chromium too: motion.spec's frame screenshots launch Chromium from the
    // WebKit projects (CI 45216853194 failed without it).
    expect(ci).toMatch(/scripts\/ci\/playwright-install\.sh chromium webkit/);
  });

  it("[P0-14] native Windows gets a pointer to WSL2, the one Windows setup whose results match CI", () => {
    expect(nativeWindowsWarning("win32")).toMatch(/WSL2/);
    expect(nativeWindowsWarning("linux")).toBeNull();
    expect(nativeWindowsWarning("darwin")).toBeNull();
  });
});

describe("[P0-14] perf-budget specs run alone, one worker (process audit, 21 Nov)", () => {
  it("[P0-14] only the task's @perf specs, on one worker", () => {
    const args = perfE2eArgs(["PD-03"], GATE_LINUX_PROJECTS);
    const grep = new RegExp(args[args.indexOf("--grep") + 1] ?? "");
    expect(grep.test("[PD-03] 200-burst stress at 4× CPU @perf")).toBe(true);
    expect(grep.test("[PD-03] the loop sleeps once idle")).toBe(false);
    expect(grep.test("[P1-08] the pour holds 60 fps @perf")).toBe(false);
    // Frame-rate budgets carry @fps: measured nightly on CI and in gate:phase, never by a laptop's task gate.
    expect(grep.test("[PD-03] 200-burst stress at 4× CPU: 60 fps @fps")).toBe(false);
    expect(args.slice(args.indexOf("--workers"), args.indexOf("--workers") + 2)).toEqual([
      "--workers",
      "1",
    ]);
  });
});

describe("[DR-02] gate:task knows the demo release phase's task IDs (phase DR, human 17 Dec 2026)", () => {
  const phases = "- [x] DR-01 · Stop\n- [ ] DR-02 · Staging\n- [ ] P6-01 · Later\n";
  it("[DR-02] takes a DR ID from arguments, unpushed commits and the branch name", () => {
    expect(resolveTaskIds(["DR-02"], "", phases).ids).toEqual(["DR-02"]);
    expect(resolveTaskIds([], "feat(market): DR-02 step B", phases).ids).toEqual(["DR-02"]);
    expect(resolveTaskIds([], "", phases, "wip/DR-02").ids).toEqual(["DR-02"]);
  });
  it("[DR-02] the next unticked task can be a DR task", () => {
    expect(nextUntickedTask(phases)).toBe("DR-02");
  });
});

describe("[DI-01] gate:task knows the international demo phase's task IDs (phase DI, human 21 Dec 2026)", () => {
  const phases = "- [ ] DI-01 · Shop country\n- [ ] DI-02 · Mobiles\n- [ ] P6-01 · Later\n";
  it("[DI-01] takes a DI ID from arguments, unpushed commits and the branch name", () => {
    expect(resolveTaskIds(["DI-01"], "", phases).ids).toEqual(["DI-01"]);
    expect(resolveTaskIds([], "feat(registration): DI-01 step A", phases).ids).toEqual(["DI-01"]);
    expect(resolveTaskIds([], "", phases, "wip/DI-01").ids).toEqual(["DI-01"]);
  });
  it("[DI-01] the next unticked task can be a DI task", () => {
    expect(nextUntickedTask(phases)).toBe("DI-01");
  });
});

describe("[P0-14] the gate's Linux browsers fit in Docker's memory (KI-244, KI-281)", () => {
  it("runs three at a time, and leaves the one-worker perf step alone", () => {
    expect(linuxArgs(["--grep", "x"])).toEqual(["--grep", "x", "--workers", "3"]);
    const perf = ["--grep", "@perf", "--workers", "1"];
    expect(linuxArgs(perf)).toEqual(perf);
  });
});
