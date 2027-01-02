/**
 * Re-checks Stryker's static survivors by hand (P3-14 step G, KI-228). A "static" mutant (module-level code: tables,
 * regexes, constants) that tests also reach isn't skipped by `ignoreStatic`; Stryker's vitest runner then reports
 * it "Survived" though the module's tests kill it (checked by hand: every one of 24 in `announcements.ts`). This
 * script applies each static survivor from the HTML report to the source, runs the module's related unit tests,
 * restores the file (a SIGINT/SIGTERM restores it too), and prints each module's score with those results counted. A
 * mutant counts as killed only when at least one test failed (`killedByRun`, P3 close review M1). Non-static verdicts are kept as
 * Stryker gave them (they run with per-test coverage and are reliable).
 *
 * `pnpm test:mutation` runs it as `--stryker`: Stryker first, then the check (KI-228), on the modules changed since
 * the last passed phase gate; `--all` takes every listed module (P5-14). Alone, after a Stryker run:
 * `pnpm exec tsx scripts/mutation-static-check.ts [report.html] [--min 80]`. Exit 1 when a module is under `--min`.
 * Never run it while something else edits the mutated files.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os, { constants as osConstants } from "node:os";
import path from "node:path";
import { isDirectRun } from "../src/lib/is-direct-run";
import strykerConfig from "../stryker.config.mjs";
import {
  changedSince,
  LAST_PHASE_GATE,
  listedAt,
  modulesToMutate,
  skippedNote,
  unscored,
} from "./lib/mutation-scope";

type Position = { line: number; column: number };
export type Mutant = {
  id: string;
  mutatorName: string;
  replacement: string;
  status: string;
  static?: boolean;
  location: { start: Position; end: Position };
};
export type Report = { files: Record<string, { mutants: Mutant[] }> };

/** The report JSON embedded in Stryker's HTML reporter (`app.report = {...}`; a `<` in a string is written `<"+"`,
 * so no `</script>` closes the page early). */
export function extractReport(html: string): Report {
  const marker = 'report = {"files"';
  const at = html.indexOf(marker);
  if (at < 0) throw new Error("no Stryker report found in the HTML");
  const text = html.slice(at + "report = ".length).replaceAll('<"+"', "<");
  // The object ends where its braces balance (strings skipped).
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(text.slice(0, i + 1)) as Report;
  }
  throw new Error("the Stryker report JSON is cut short");
}

/** The source with the mutant's range (1-based lines and columns, end exclusive) replaced. */
export function applyMutant(source: string, m: Pick<Mutant, "location" | "replacement">): string {
  const starts = [0];
  for (const line of source.split("\n")) starts.push((starts.at(-1) ?? 0) + line.length + 1);
  const offset = (p: Position): number => {
    const lineStart = starts[p.line - 1];
    if (lineStart === undefined) throw new Error(`line ${String(p.line)} is outside the file`);
    return lineStart + p.column - 1;
  };
  return (
    source.slice(0, offset(m.location.start)) + m.replacement + source.slice(offset(m.location.end))
  );
}

const DETECTED = new Set(["Killed", "Timeout"]);
const UNDETECTED = new Set(["Survived", "NoCoverage"]);

export const isStaticSurvivor = (m: Mutant): boolean =>
  m.static === true && UNDETECTED.has(m.status);

/** Stryker's score with the hand-checked static survivors counted (errors and ignored mutants left out, as Stryker). */
export function score(
  mutants: readonly Mutant[],
  killedByHand: ReadonlySet<string> = new Set(),
): number {
  let detected = 0;
  let undetected = 0;
  for (const m of mutants) {
    if (DETECTED.has(m.status) || (UNDETECTED.has(m.status) && killedByHand.has(m.id))) detected++;
    else if (UNDETECTED.has(m.status)) undetected++;
  }
  const total = detected + undetected;
  return total === 0 ? 100 : (detected / total) * 100;
}

/** How one `vitest related` run on a mutated file ended. */
export type RelatedRun = {
  status: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the run couldn't start (or was killed by our own timeout). */
  error?: Error;
  /** The JSON reporter's output, or null when the run wrote none. */
  report: string | null;
};

/**
 * Did the module's unit tests kill the mutant? Only when the run finished and at least one test failed (P3 close
 * review M1): "No test files found", a crash, a transform error (failed suites, no failed test), a timeout, a spawn
 * error or a report we can't read are not kills, so they never raise a module's score.
 */
export function killedByRun(run: RelatedRun): boolean {
  if (run.error !== undefined || run.signal !== null || run.status === 0 || run.report === null)
    return false;
  try {
    const parsed = JSON.parse(run.report) as { numFailedTests?: unknown };
    return typeof parsed.numFailedTests === "number" && parsed.numFailedTests > 0;
  } catch {
    return false;
  }
}

const VITEST_CLI = path.join(
  path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
);
const RELATED_TIMEOUT_MS = 300_000;

/** The child running now, so a signal can stop it with us. */
let running: ChildProcess | null = null;

/** Runs the file's related unit tests with the JSON reporter (`command`: the vitest CLI; tests pass another). */
export function runRelated(
  file: string,
  reportFile: string,
  {
    command = [process.execPath, VITEST_CLI],
    timeoutMs = RELATED_TIMEOUT_MS,
  }: { command?: readonly string[]; timeoutMs?: number } = {},
): Promise<RelatedRun> {
  rmSync(reportFile, { force: true });
  const [bin = process.execPath, ...pre] = command;
  return new Promise((resolve) => {
    let settled = false;
    let error: Error | undefined;
    const settle = (status: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running = null;
      const report = existsSync(reportFile) ? readFileSync(reportFile, "utf8") : null;
      resolve({ status, signal, ...(error ? { error } : {}), report });
    };
    const child = spawn(
      bin,
      [
        ...pre,
        "related",
        "--run",
        "--project",
        "unit",
        "--reporter=json",
        `--outputFile=${reportFile}`,
        file,
      ],
      { stdio: "ignore" },
    );
    running = child;
    const timer = setTimeout(() => {
      error = new Error(`timed out after ${String(timeoutMs)} ms`);
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (e) => {
      error = e;
      settle(null, null);
    });
    child.on("close", settle);
  });
}

/**
 * Puts a mutated file back when the run is stopped (Ctrl-C, SIGTERM from a watchdog): `track` names the file being
 * mutated and its original, `clear` once it is restored; `onSignal` writes the original back and gives the exit code.
 */
export function restorer(write: (file: string, text: string) => void = writeFileSync): {
  track: (file: string, original: string) => void;
  clear: () => void;
  onSignal: (signal: "SIGINT" | "SIGTERM") => number;
} {
  let tracked: { file: string; original: string } | null = null;
  return {
    track: (file, original) => {
      tracked = { file, original };
    },
    clear: () => {
      tracked = null;
    },
    onSignal: (signal) => {
      if (tracked) write(tracked.file, tracked.original);
      tracked = null;
      return 128 + osConstants.signals[signal];
    },
  };
}

/** What `--stryker` does with Stryker's own exit (KI-228): Stryker's `break` is one total over every mutated file
 * and counts static survivors that the tests do kill, so its exit 1 after a finished run isn't the verdict; the
 * per-module `--min` is (stricter: every module at or above it puts the total there too). A run that wrote no
 * report (crash, failed dry run, timeout) fails with Stryker's code, never 0. */
export function strykerOutcome(
  exitCode: number | null,
  reportWritten: boolean,
): { proceed: true } | { proceed: false; exitCode: number } {
  if (reportWritten) return { proceed: true };
  return { proceed: false, exitCode: exitCode === null || exitCode === 0 ? 1 : exitCode };
}

/** `--stryker`: remove the last report (a stale one is never re-scored), run `stryker run` on these modules, and say
 * whether the static check may go on. */
function runStryker(reportPath: string, modules: readonly string[]): boolean {
  rmSync(reportPath, { force: true });
  const r = spawnSync("pnpm", ["exec", "stryker", "run", "--mutate", modules.join(",")], {
    stdio: "inherit",
  });
  const outcome = strykerOutcome(r.status, existsSync(reportPath));
  if (outcome.proceed) return true;
  console.error(
    `[mutation] Stryker wrote no report (exit ${String(r.status)}): no scores to check`,
  );
  process.exitCode = outcome.exitCode;
  return false;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const minAt = args.indexOf("--min");
  const min = minAt >= 0 ? Number(args[minAt + 1]) : 80;
  const reportPath =
    args.find((a, i) => !a.startsWith("--") && i !== minAt + 1) ?? ".artifacts/mutation/index.html";
  let asked: string[] = [];
  if (args.includes("--stryker")) {
    const listed = strykerConfig.mutate;
    const all = args.includes("--all");
    const gate = LAST_PHASE_GATE.commit;
    asked = all
      ? modulesToMutate(listed, listed, listed)
      : modulesToMutate(listed, changedSince(gate), listedAt(gate));
    console.warn(
      `[mutation] ${String(asked.length)} of ${String(listed.length)} rules modules${all ? "" : ` changed since ${LAST_PHASE_GATE.task} (${LAST_PHASE_GATE.commit.slice(0, 9)})`}: ${asked.join(", ") || "nothing to run"}`,
    );
    const skipped = skippedNote(listed, asked);
    if (skipped !== null) console.warn(skipped);
    if (asked.length === 0 || !runStryker(reportPath, asked)) return;
  }
  const report = extractReport(readFileSync(reportPath, "utf8"));
  const missing = unscored(asked, report.files);
  if (missing.length > 0) throw new Error(`[mutation] no mutants for: ${missing.join(", ")}`);
  const vitestReport = path.join(os.tmpdir(), `mutation-static-check-${String(process.pid)}.json`);
  const guard = restorer();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      running?.kill("SIGKILL");
      const code = guard.onSignal(signal);
      console.error(`[mutation] ${signal}: the mutated file is restored; stopping`);
      process.exit(code);
    });
  let below = 0;
  for (const [file, { mutants }] of Object.entries(report.files)) {
    const original = readFileSync(file, "utf8");
    const killed = new Set<string>();
    const left: string[] = [];
    guard.track(file, original);
    try {
      for (const m of mutants.filter(isStaticSurvivor)) {
        writeFileSync(file, applyMutant(original, m));
        if (killedByRun(await runRelated(file, vitestReport))) killed.add(m.id);
        else
          left.push(
            `${file}:${String(m.location.start.line)}:${String(m.location.start.column)} ${m.mutatorName}`,
          );
      }
    } finally {
      writeFileSync(file, original);
      guard.clear();
    }
    const adjusted = score(mutants, killed);
    if (adjusted < min) below++;
    console.warn(
      `${file}: Stryker ${score(mutants).toFixed(2)}% → ${adjusted.toFixed(2)}% (${String(killed.size)} static survivors killed by hand, ${String(left.length)} left)`,
    );
    for (const l of left) console.warn(`  still survives: ${l}`);
  }
  rmSync(vitestReport, { force: true });
  process.exitCode = below > 0 ? 1 : 0;
}

if (isDirectRun(import.meta.url))
  main().catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
