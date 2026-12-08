/**
 * Re-checks Stryker's static survivors by hand (P3-14 step G, KI-228). A "static" mutant (module-level code: tables,
 * regexes, constants) that tests also reach isn't skipped by `ignoreStatic`; Stryker's vitest runner then reports
 * it "Survived" though the module's tests kill it (checked by hand: every one of 24 in `announcements.ts`). This
 * script applies each static survivor from the HTML report to the source, runs the module's related unit tests,
 * restores the file, and prints each module's score with those results counted. Non-static verdicts are kept as
 * Stryker gave them (they run with per-test coverage and are reliable).
 *
 * `pnpm test:mutation` runs it as `--stryker`: Stryker first, then the check (KI-228). Alone, after a Stryker run:
 * `pnpm exec tsx scripts/mutation-static-check.ts [report.html] [--min 80]`. Exit 1 when a module is under `--min`.
 * Never run it while something else edits the mutated files.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isDirectRun } from "../src/lib/is-direct-run";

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

function relatedUnitTestsFail(file: string): boolean {
  const r = spawnSync(
    "pnpm",
    ["-s", "exec", "vitest", "related", "--run", "--project", "unit", file],
    {
      encoding: "utf8",
      timeout: 300_000,
    },
  );
  return r.status !== 0;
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

/** `--stryker`: remove the last report (a stale one is never re-scored), run `stryker run`, and say whether the
 * static check may go on. */
function runStryker(reportPath: string): boolean {
  rmSync(reportPath, { force: true });
  const r = spawnSync("pnpm", ["exec", "stryker", "run"], { stdio: "inherit" });
  const outcome = strykerOutcome(r.status, existsSync(reportPath));
  if (outcome.proceed) return true;
  console.error(
    `[mutation] Stryker wrote no report (exit ${String(r.status)}): no scores to check`,
  );
  process.exitCode = outcome.exitCode;
  return false;
}

function main(): void {
  const args = process.argv.slice(2);
  const minAt = args.indexOf("--min");
  const min = minAt >= 0 ? Number(args[minAt + 1]) : 80;
  const reportPath =
    args.find((a, i) => !a.startsWith("--") && i !== minAt + 1) ?? ".artifacts/mutation/index.html";
  if (args.includes("--stryker") && !runStryker(reportPath)) return;
  const report = extractReport(readFileSync(reportPath, "utf8"));
  let below = 0;
  for (const [file, { mutants }] of Object.entries(report.files)) {
    const original = readFileSync(file, "utf8");
    const killed = new Set<string>();
    const left: string[] = [];
    try {
      for (const m of mutants.filter(isStaticSurvivor)) {
        writeFileSync(file, applyMutant(original, m));
        if (relatedUnitTestsFail(file)) killed.add(m.id);
        else
          left.push(
            `${file}:${String(m.location.start.line)}:${String(m.location.start.column)} ${m.mutatorName}`,
          );
      }
    } finally {
      writeFileSync(file, original);
    }
    const adjusted = score(mutants, killed);
    if (adjusted < min) below++;
    console.warn(
      `${file}: Stryker ${score(mutants).toFixed(2)}% → ${adjusted.toFixed(2)}% (${String(killed.size)} static survivors killed by hand, ${String(left.length)} left)`,
    );
    for (const l of left) console.warn(`  still survives: ${l}`);
  }
  process.exitCode = below > 0 ? 1 : 0;
}

if (isDirectRun(import.meta.url)) main();
