/**
 * `pnpm gate:task [TASK-ID…]` — the task gate (TESTING §4, P0-14):
 *   1. every part of `pnpm check` (read from package.json, so the two never drift), unit tests counted;
 *   2. `pnpm test:int` (integration + authz matrix);
 *   3. the production build — the same `.next-e2e` build `pnpm e2e` serves (one build, not two) — and
 *      `check:bundle` on it; then `pnpm sast` (Semgrep, scripts/sast.ts: the same command CI runs);
 *   4. E2E specs tagged with the task ID(s), on that build, the Chromium projects in the Linux container (flaky =
 *      failure); the WebKit projects run on CI for every push, and main only takes a commit CI passed;
 *   5. the working tree is exactly as before.
 * Task IDs: arguments, else the IDs in the commits not yet pushed, else the next unticked task in PHASES.md.
 * Needs `pnpm services:up`. Exit 0 only if every step passed.
 */
import "./load-env";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { E2E_DIST_DIR, ensureProductionBuild, PLAYWRIGHT_CLI } from "./e2e";
import { startLinuxBrowsers } from "./e2e-linux";
import { e2eVapid } from "./lib/e2e-vapid";
import {
  commandStep,
  exec,
  GATE_DIR,
  parsePlaywrightReport,
  runSteps,
  STEP_LIMITS,
  summarise,
  timeoutNote,
  treeState,
  treeStep,
  vitestStep,
  type StepResult,
} from "./lib/gate";
import { writeStamp, workingTreeHash } from "./lib/gate-stamp";
import { isDirectRun } from "../src/lib/is-direct-run";
import { e2eServerEnv } from "../tests/e2e/support/server-env";

// Phase tasks (P1-10), design-phase tasks (PD-01, phase PD), countries tasks (IC-4: one digit), security items
// (S-03), journeys (J2). The same IDs as a test title's tag (scripts/check-test-titles.ts).
const PHASE_ID = String.raw`(?:P\d|PD|PX|DR|DI|S)-\d{2}[a-z]?|IC-\d`;
export const TASK_ID = new RegExp(String.raw`\b(${PHASE_ID}|J\d{1,2})\b`, "g");
const TASK_ARG = new RegExp(String.raw`^(?:${PHASE_ID}|J\d{1,2})$`);
const TASK_BRANCH = new RegExp(String.raw`^(?:wip|t)/(${PHASE_ID})$`);

/** Splits the `check` script ("pnpm a && pnpm b …") into its pnpm script names. */
export function checkParts(checkScript: string): string[] {
  return checkScript.split("&&").map((part) => {
    const m = /^\s*pnpm (?:run )?([\w:-]+)\s*$/.exec(part);
    if (!m?.[1]) throw new Error(`gate:task can't mirror check part "${part.trim()}"`);
    return m[1];
  });
}

/** The first unticked task line in PHASES.md (`- [ ] P0-14 · …`). */
export function nextUntickedTask(phasesMd: string): string | null {
  return /^- \[ \] ((?:P\d|PD|DR|DI|S)-\d{2}[a-z]?|IC-\d)\b/m.exec(phasesMd)?.[1] ?? null;
}

/** Throws on an argument that is no task ID: dropped, it let the gate pass with no E2E test run (KI-210). */
export function resolveTaskIds(
  args: string[],
  unpushedMessages: string,
  phasesMd: string,
  branch = "",
): { ids: string[]; source: string } {
  const fromArgs = args.filter((a) => a !== "--"); // `pnpm gate:task -- P0-14`
  const unknown = fromArgs.filter((a) => !TASK_ARG.test(a));
  if (unknown.length > 0)
    throw new Error(
      `not a task ID: ${unknown.map((a) => `"${a}"`).join(", ")} (expected e.g. P2-12, P3-02b, PD-03, IC-4, S-01, J2)`,
    );
  if (fromArgs.length > 0) return { ids: fromArgs, source: "arguments" };
  const fromCommits = [...new Set([...unpushedMessages.matchAll(TASK_ID)].map((m) => m[1] ?? ""))];
  if (fromCommits.length > 0) return { ids: fromCommits, source: "unpushed commits" };
  // A task branch names its task (`wip/P2-12`): in parallel mode the next unticked task can be the other lane's.
  const fromBranch = TASK_BRANCH.exec(branch)?.[1];
  if (fromBranch) return { ids: [fromBranch], source: `branch ${branch}` };
  const next = nextUntickedTask(phasesMd);
  return next
    ? { ids: [next], source: "next unticked task in PHASES.md" }
    : { ids: [], source: "none" };
}

/** Playwright `--grep` for any of the IDs as a title tag: `[P0-14]`. */
export const grepFor = (ids: string[]): string =>
  `\\[(${ids.map((id) => id.replace(/[-]/g, "\\-")).join("|")})\\]`;

export function currentBranch(): string {
  const r = spawnSync("git", ["branch", "--show-current"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/**
 * Subjects only: a body also names the tasks a commit hands work to, and the gate then ran those tasks' E2E instead of
 * this one's (P1-05 `f1b2658`: 0 tests). No ID in a subject → the branch name, then PHASES (`resolveTaskIds`).
 */
export function unpushedCommitMessages(cwd?: string): string {
  const r = spawnSync("git", ["log", "--format=%s", "@{upstream}..HEAD"], {
    encoding: "utf8",
    cwd,
  });
  return r.status === 0 ? r.stdout : "";
}

/**
 * The gate's E2E runs in the Linux Playwright container (`pnpm e2e:linux`), so a local pass means what CI's pass
 * means. Process audit 21 Nov: 11 of 18 red CI runs in a week were Linux-only E2E failures that a host-OS gate
 * could not see. WebKit is not run here (DECISIONS 22 Nov): no laptop WebKit is evidence (Windows: 12 Nov; Linux
 * WebKit in a laptop's Docker VM renders ~1 frame/s after a load: 21 Nov; the Mac's alone can't speak for the
 * other laptop). CI runs the task's and the changed specs on `CI_WEBKIT_PROJECTS` for every push
 * (`pnpm e2e:ci-webkit`), and the pre-push hook lets main take only a commit CI passed, so every commit on main
 * has passed all five projects, on the same machines every time.
 */
export const GATE_LINUX_PROJECTS = ["chromium", "pixel7", "desktop1440"] as const;
export const CI_WEBKIT_PROJECTS = ["webkit", "iphone14"] as const;

/**
 * Native Windows (not WSL2) can't give the same results as CI and the Mac: Docker bind mounts, cmd.exe spawns,
 * Git Bash path rewriting, suites that skip there (DECISIONS 22 Nov). The gate still runs, with this warning.
 */
export function nativeWindowsWarning(platform: NodeJS.Platform): string | null {
  return platform === "win32"
    ? "[gate:task] native Windows: work inside WSL2 (Ubuntu, repo on the Linux filesystem), the one Windows setup whose results match CI (DECISIONS 22 Nov, H-51)"
    : null;
}

type Projects = readonly string[];
const projectArgs = (projects: Projects): string[] => projects.flatMap((p) => ["--project", p]);

export const taskE2eArgs = (ids: string[], projects: Projects): string[] => [
  ...projectArgs(projects),
  "--grep",
  grepFor(ids),
  "--pass-with-no-tests",
];

/** The task's perf-budget specs alone, one worker (playwright.config: @perf runs only with PERF=1). */
export const perfE2eArgs = (ids: string[], projects: Projects): string[] => [
  ...projectArgs(projects),
  "--grep",
  ids.length > 0 ? `^(?=.*${grepFor(ids)})(?=.*@perf)` : "@perf",
  "--workers",
  "1",
  "--pass-with-no-tests",
];

/** At most three browsers at once in the container: Docker has about 3 GB, and five crashed tabs (KI-244, KI-281). */
export const linuxArgs = (args: string[]): string[] =>
  args.includes("--workers") ? args : [...args, "--workers", "3"];

/** Runs an E2E step with the browsers in the Linux container; a container that won't start fails the step. */
export function linuxE2eStep(
  name: string,
  args: string[],
  env: Record<string, string> = {},
  timeoutMin: number = STEP_LIMITS.e2eTask,
): StepResult {
  const lx = startLinuxBrowsers();
  if ("error" in lx) return { name, status: "fail", seconds: 0, note: lx.error };
  try {
    return e2eStep(name, linuxArgs(args), { ...env, PW_WS_ENDPOINT: lx.endpoint }, timeoutMin);
  } finally {
    lx.stop();
  }
}

/** `timeoutMin`: the step's limit (STEP_LIMITS); the task's own specs take minutes, the 5-project run longer. */
export function e2eStep(
  name: string,
  args: string[],
  env: Record<string, string> = {},
  timeoutMin: number = STEP_LIMITS.e2eTask,
): StepResult {
  const report = path.join(GATE_DIR, `${name.replace(/\W+/g, "-")}.json`);
  rmSync(report, { force: true });
  const r = exec(name, process.execPath, [PLAYWRIGHT_CLI, "test", ...args, "--reporter=json"], {
    // The build's throwaway VAPID pair when the env has none (KI-218; one pair per process).
    env: {
      ...process.env,
      ...e2eVapid({ ...process.env, ...e2eServerEnv() }).add,
      ...env,
      E2E_MODE: "prod",
      PLAYWRIGHT_JSON_OUTPUT_NAME: report,
    },
    timeoutMin,
  });
  const counts = parsePlaywrightReport(report);
  const ok = r.ok && counts !== null && counts.failed === 0 && counts.flaky === 0;
  const note = r.timedOut
    ? timeoutNote(r)
    : !counts
      ? "no Playwright report (server failed to start?)"
      : counts.flaky > 0
        ? `${counts.flaky} flaky (counts as a failure, TESTING §7)`
        : counts.failed > 0
          ? `${counts.failed} failed`
          : counts.passed === 0
            ? "no specs carry this tag (none needed for this task?)"
            : undefined;
  return {
    name,
    status: ok ? "pass" : "fail",
    seconds: r.seconds,
    ...(counts ? { counts } : {}),
    ...(note ? { note } : {}),
  };
}

function taskIdsOrExit(): ReturnType<typeof resolveTaskIds> {
  try {
    return resolveTaskIds(
      process.argv.slice(2),
      unpushedCommitMessages(),
      readFileSync(path.join("docs", "PHASES.md"), "utf8"),
      currentBranch(),
    );
  } catch (err) {
    console.error(`[gate:task] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

function main(): void {
  const before = treeState();
  const testedTree = workingTreeHash();
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const checkScript = pkg.scripts.check;
  if (!checkScript) throw new Error("package.json has no check script");
  const { ids, source } = taskIdsOrExit();
  console.warn(`[gate:task] task ${ids.join(", ") || "(none)"} — from ${source}`);
  const windows = nativeWindowsWarning(process.platform);
  if (windows) console.warn(windows);

  const steps: Array<{ name: string; run: () => StepResult }> = checkParts(checkScript).map(
    (script) => ({
      name: script,
      run: () =>
        script === "test:unit"
          ? vitestStep("test-unit", ["--project", "unit"])
          : commandStep(script, "pnpm", [script]),
    }),
  );
  steps.push(
    {
      name: "test-int",
      run: () =>
        vitestStep(
          "test-int",
          ["--project", "integration", "--project", "integration-exclusive"],
          STEP_LIMITS.integration,
        ),
    },
    // A release migrates as moz_owner and seeds as moz_worker on a throwaway Postgres, as in CI (KI-120).
    {
      name: "db:release-check",
      run: () => commandStep("db:release-check", "pnpm", ["db:release-check"]),
    },
    {
      name: "production build",
      run: () => {
        const b = ensureProductionBuild();
        return {
          name: "production build",
          status: b.ok ? "pass" : "fail",
          seconds: b.seconds,
          note: b.ok
            ? b.reused
              ? "reused (sources unchanged)"
              : E2E_DIST_DIR
            : "see .artifacts/e2e/build.log",
        };
      },
    },
    {
      name: "check:bundle",
      run: () => commandStep("check:bundle", "pnpm", ["check:bundle", E2E_DIST_DIR]),
    },
    // Semgrep, as in CI (P0-18: a CI-only check let a finding through).
    { name: "sast", run: () => commandStep("sast", "pnpm", ["sast"]) },
    // ShellCheck on the root scripts for the VPS (P0-15), as in CI.
    { name: "lint:sh", run: () => commandStep("lint:sh", "pnpm", ["lint:sh"]) },
  );
  if (ids.length > 0) {
    const task = ids.join(",");
    steps.push(
      {
        name: `e2e ${task} (Linux Chromium)`,
        run: () =>
          linuxE2eStep(`e2e ${task} (Linux Chromium)`, taskE2eArgs(ids, GATE_LINUX_PROJECTS)),
      },
      {
        name: `e2e perf ${task} (Linux Chromium, 1 worker)`,
        run: () =>
          linuxE2eStep(
            `e2e perf ${task} (Linux Chromium, 1 worker)`,
            perfE2eArgs(ids, GATE_LINUX_PROJECTS),
            { PERF: "1" },
          ),
      },
    );
    // No local run of the changed specs (process speed, human 23 Nov 2026): CI runs every spec on Chromium and
    // the task's + changed specs on WebKit for every push, and main only takes a commit CI passed.
    // Molten parity (PD-01): a PD task also runs its parity specs ([PD-nn] titles), both browsers.
    const pd = ids.filter((id) => id.startsWith("PD-"));
    if (pd.length > 0) {
      steps.push({
        name: `parity ${pd.join(",")}`,
        run: () =>
          e2eStep(
            `parity ${pd.join(",")}`,
            [
              "--project",
              "parity-chromium",
              "--project",
              "parity-webkit",
              "--grep",
              grepFor(pd),
              "--pass-with-no-tests",
            ],
            { PARITY: "1" },
          ),
      });
    }
  } else {
    steps.push({
      name: "e2e (task)",
      run: () => ({
        name: "e2e (task)",
        status: "fail",
        seconds: 0,
        note: "no task ID: pass one (pnpm gate:task P0-14)",
      }),
    });
  }

  const { results, skipped } = runSteps(steps);
  const tree = treeStep(before);
  results.push(tree);
  const code = summarise("gate:task", results, skipped);
  // Pass stamp for the exact content tested, so the pre-push hook needn't run the same gate again.
  if (code === 0 && tree.status === "pass" && testedTree && ids.length > 0)
    writeStamp(testedTree, ids);
  process.exit(code);
}

if (isDirectRun(import.meta.url)) main();
