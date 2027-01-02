/**
 * Shared runner for `pnpm gate:task` / `pnpm gate:phase` (P0-14, TESTING §4). Each step's full output goes to
 * `.artifacts/gate/<step>.log`; the console gets one line per step and, on failure, the log's last lines.
 * Steps run in order and stop at the first failure (a later suite on a broken base only adds noise).
 * Every step runs under a watchdog (`watchdog.mjs`) with a time limit, so a hung step fails in minutes with
 * "TIMED OUT" instead of blocking the gate (21 Nov 2026: a finished-but-never-exiting integration run held
 * the gate for ~55 min). Limits are generous multiples of a normal run; `GATE_TIMEOUT_SCALE=2` doubles them.
 */
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Counts = { passed: number; failed: number; skipped: number; flaky: number };

export type StepResult = {
  name: string;
  status: "pass" | "fail" | "not-verified";
  seconds: number;
  /** Test counts when the step is a test suite. */
  counts?: Counts;
  /** One short line: why it failed, why it is not verified, or what it covered. */
  note?: string;
};

export const GATE_DIR = path.join(".artifacts", "gate");
const shell = process.platform === "win32";
const text = (v: unknown): string => (typeof v === "string" ? v : "");

export const logPath = (name: string): string =>
  path.join(GATE_DIR, `${name.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}.log`);

/**
 * `pnpm` needs a shell on Windows (pnpm.cmd), and a shell re-parses its arguments. Every argument the gate passes
 * is a script name, flag or path, so anything else is refused rather than handed to cmd.exe.
 */
export function assertShellSafe(args: readonly string[]): void {
  const bad = args.find((a) => !/^[\w:.=@\\/-]+$/.test(a));
  if (bad !== undefined)
    throw new Error(`[gate] refusing a shell argument: ${JSON.stringify(bad)}`);
}

/**
 * The gate loads `.env.local` (scripts/load-env), which sets NODE_ENV=development for `pnpm dev`. Children must
 * not inherit it: Vitest only defaults NODE_ENV to "test" when unset, and next build/start set "production"
 * themselves. (Found when the gate's integration run saw NODE_ENV=development.)
 */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  Reflect.deleteProperty(copy, "NODE_ENV");
  return copy;
}

export const WATCHDOG = fileURLToPath(new URL("./watchdog.mjs", import.meta.url));
/**
 * Step time limits in minutes: about 3× a normal run on the slower developer laptop (Windows, 21 Nov 2026:
 * check parts ≤ 3, unit 3, integration 6, build ~5, task E2E ~15), so only a hung step ever reaches one.
 * Raise a limit (with a DECISIONS line) if a suite grows; `GATE_TIMEOUT_SCALE` scales all of them for a run.
 */
export const STEP_LIMITS = {
  default: 20,
  integration: 25,
  build: 25,
  e2eTask: 45,
  coverage: 30,
  mutation: 90,
  /** 4,640 specs on 5 projects at 3 workers: ~80–110 min (47 min for 2,670 on 10 Dec, 1.74× the specs now). */
  e2eFull: 240,
  /** 39 throttled page runs, one worker: 90 min measured on the Mac (Jan 2027; 7 runs, 13 min, on 9 Dec). */
  lighthouse: 120,
} as const;
export const DEFAULT_STEP_TIMEOUT_MIN = STEP_LIMITS.default;
export const TIMED_OUT = "[gate] TIMED OUT";

/** Minutes → ms, times `GATE_TIMEOUT_SCALE` (a positive number; anything else counts as 1). */
export function stepTimeoutMs(
  minutes: number = DEFAULT_STEP_TIMEOUT_MIN,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const scale = Number(env.GATE_TIMEOUT_SCALE ?? "1");
  return Math.round(minutes * (Number.isFinite(scale) && scale > 0 ? scale : 1) * 60_000);
}

export type ExecOptions = SpawnSyncOptions & { timeoutMin?: number };
export type ExecResult = { ok: boolean; output: string; seconds: number; timedOut: boolean };

/**
 * Runs one command under the watchdog: the step's own exit code, or a failure marked `timedOut` once it runs
 * past its limit (the whole process tree is killed). Output is collected exactly as before.
 */
/**
 * How to start `pnpm <args>` without a shell: pnpm's own JS entry under node (`npm_execpath`, set whenever the
 * caller was started by pnpm, as `pnpm gate:task` is), or pnpm's native binary itself (pnpm 12 ships
 * `pnpm.exe`; found on the Windows laptop 21 Nov, where every run still went through cmd.exe and a `|` in
 * `pnpm e2e:linux -g "a|b"` became a pipe). Windows otherwise needs cmd.exe for pnpm.cmd; that fallback is
 * kept only for a direct `tsx` run, with every argument checked by assertShellSafe.
 */
export function pnpmInvocation(
  args: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): { cmd: string; args: string[]; shell: boolean } {
  const entry = env.npm_execpath ?? "";
  if (/pnpm[^/\\]*\.(c?js|mjs)$/i.test(entry))
    return { cmd: process.execPath, args: [entry, ...args], shell: false };
  if (/[/\\]pnpm(\.exe)?$/i.test(entry)) return { cmd: entry, args, shell: false };
  return { cmd: "pnpm", args, shell };
}

export function runWatched(cmd: string, args: string[], opts: ExecOptions = {}): ExecResult {
  const { timeoutMin, ...spawnOpts } = opts;
  const run = cmd === "pnpm" ? pnpmInvocation(args) : { cmd, args, shell: false };
  if (run.shell) assertShellSafe(run.args);
  const started = Date.now();
  const env = childEnv(spawnOpts.env ?? process.env);
  // Shell only for pnpm.cmd on Windows without npm_execpath (inside the watchdog), arguments checked above.
  if (run.shell) env.GATE_WATCHDOG_SHELL = "1";
  else Reflect.deleteProperty(env, "GATE_WATCHDOG_SHELL");
  const r = spawnSync(
    process.execPath,
    [WATCHDOG, String(stepTimeoutMs(timeoutMin)), run.cmd, ...run.args],
    {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      ...spawnOpts,
      env,
    },
  );
  // stdout/stderr are null when the process could not be spawned, whatever the types say.
  const output = `${text(r.stdout)}\n${text(r.stderr)}${r.error ? `\n${r.error.message}` : ""}`;
  return {
    ok: r.status === 0,
    output,
    seconds: Math.round((Date.now() - started) / 1000),
    timedOut: r.status === 124 && output.includes(TIMED_OUT),
  };
}

export function exec(
  name: string,
  cmd: string,
  args: string[],
  opts: ExecOptions = {},
): ExecResult {
  mkdirSync(GATE_DIR, { recursive: true });
  const r = runWatched(cmd, args, opts);
  writeFileSync(logPath(name), r.output);
  return r;
}

/** The note a timed-out step reports. */
export const timeoutNote = (r: ExecResult, extra = ""): string =>
  `TIMED OUT after ${String(Math.round(r.seconds / 60))} min (hung process killed${extra}; see the step log)`;

export const tail = (text: string, lines = 25): string =>
  text.trim().split("\n").slice(-lines).join("\n");

/** A plain command step (pass/fail on exit code). */
export function commandStep(
  name: string,
  cmd: string,
  args: string[],
  note?: string,
  timeoutMin?: number,
): StepResult {
  const r = exec(name, cmd, args, timeoutMin === undefined ? {} : { timeoutMin });
  return {
    name,
    status: r.ok ? "pass" : "fail",
    seconds: r.seconds,
    ...(r.ok
      ? note
        ? { note }
        : {}
      : { note: r.timedOut ? timeoutNote(r) : firstError(r.output) }),
  };
}

/** Best one-line reason from a failed command's output. */
export function firstError(output: string): string {
  const line = output
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /error|fail|✘|×|not found|refus/i.test(l) && !/^\s*$/.test(l));
  return (line ?? tail(output, 1)).slice(0, 200);
}

/** Vitest run with a JSON report → counts. */
export function vitestStep(name: string, args: string[], timeoutMin?: number): StepResult {
  const report = path.join(GATE_DIR, `${name}.json`);
  rmSync(report, { force: true });
  const r = exec(
    name,
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      ...args,
      "--reporter=dot",
      "--reporter=json",
      // Names what keeps the process alive if it doesn't exit after the run (shown in the step log).
      "--reporter=hanging-process",
      `--outputFile.json=${report}`,
    ],
    timeoutMin === undefined ? {} : { timeoutMin },
  );
  const counts = parseVitestReport(report);
  const ok = r.ok && counts !== null && counts.failed === 0;
  const failedNote = counts ? `${String(counts.failed)} failed` : firstError(r.output);
  return {
    name,
    status: ok ? "pass" : "fail",
    seconds: r.seconds,
    ...(counts ? { counts } : {}),
    ...(ok
      ? {}
      : {
          note: r.timedOut
            ? timeoutNote(r, counts ? `; the report had ${failedNote}` : "")
            : failedNote,
        }),
  };
}

export function parseVitestReport(file: string): Counts | null {
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as {
      numPassedTests: number;
      numFailedTests: number;
      numPendingTests: number;
      numTodoTests: number;
    };
    return {
      passed: j.numPassedTests,
      failed: j.numFailedTests,
      skipped: j.numPendingTests + j.numTodoTests,
      flaky: 0,
    };
  } catch {
    return null;
  }
}

/** Playwright JSON report → counts. Flaky tests count as failures (TESTING §7). */
export function parsePlaywrightReport(file: string): Counts | null {
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as {
      stats: { expected: number; unexpected: number; flaky: number; skipped: number };
    };
    return {
      passed: j.stats.expected,
      failed: j.stats.unexpected,
      skipped: j.stats.skipped,
      flaky: j.stats.flaky,
    };
  } catch {
    return null;
  }
}

/** `git status --porcelain` (untracked included): a gate must leave the working tree exactly as it found it. */
export function treeState(): string {
  const r = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    encoding: "utf8",
  });
  return r.stdout;
}

export function treeStep(before: string): StepResult {
  const after = treeState();
  if (after === before) return { name: "working tree unchanged", status: "pass", seconds: 0 };
  const changed = after
    .split("\n")
    .filter((l) => l && !before.includes(l))
    .slice(0, 5)
    .map((l) => l.slice(3))
    .join(", ");
  return {
    name: "working tree unchanged",
    status: "fail",
    seconds: 0,
    note: `the gate changed: ${changed}`,
  };
}

const pad = (s: string | number, n: number): string => String(s).padEnd(n);

/** Prints the compact summary and returns the exit code (0 only if every step passed). */
export function summarise(title: string, results: StepResult[], skipped: string[] = []): number {
  const width = Math.max(26, ...results.map((r) => r.name.length + 2));
  const lines = [
    "",
    `[${title}] ${new Date().toISOString()}`,
    `${pad("step", width)}${pad("result", 14)}${pad("time", 7)}tests (pass/fail/skip/flaky)`,
  ];
  for (const r of results) {
    const c = r.counts
      ? `${r.counts.passed}/${r.counts.failed}/${r.counts.skipped}/${r.counts.flaky}`
      : "";
    const label = r.status === "pass" ? "PASS" : r.status === "fail" ? "FAIL" : "NOT VERIFIED";
    lines.push(`${pad(r.name, width)}${pad(label, 14)}${pad(`${r.seconds}s`, 7)}${c}`);
    if (r.note) lines.push(`${pad("", width)}  ↳ ${r.note}`);
  }
  for (const s of skipped)
    lines.push(`${pad(s, width)}${pad("not run", 14)}(an earlier step failed)`);
  const ok = results.every((r) => r.status === "pass") && skipped.length === 0;
  lines.push(`[${title}] ${ok ? "PASS" : "FAIL"} — logs in ${GATE_DIR}/`);
  console.warn(lines.join("\n"));
  return ok ? 0 : 1;
}

/** Runs steps in order; after the first failure the rest are listed as not run. */
export function runSteps(steps: Array<{ name: string; run: () => StepResult }>): {
  results: StepResult[];
  skipped: string[];
} {
  const results: StepResult[] = [];
  const skipped: string[] = [];
  for (const step of steps) {
    if (results.some((r) => r.status === "fail")) {
      skipped.push(step.name);
      continue;
    }
    console.warn(`[gate] ${step.name}…`);
    const r = step.run();
    results.push(r);
    if (r.status === "fail") {
      const log = logPath(r.name);
      if (existsSync(log)) console.warn(tail(readFileSync(log, "utf8")));
    }
  }
  return { results, skipped };
}
