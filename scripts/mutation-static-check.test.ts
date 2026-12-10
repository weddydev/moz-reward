import { rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyMutant,
  extractReport,
  isStaticSurvivor,
  killedByRun,
  type Mutant,
  restorer,
  runRelated,
  score,
  strykerOutcome,
} from "./mutation-static-check";

const mutant = (over: Partial<Mutant>): Mutant => ({
  id: "1",
  mutatorName: "StringLiteral",
  replacement: '""',
  status: "Survived",
  location: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
  ...over,
});

describe("[P3-14] mutation static check (KI-228)", () => {
  it("[P3-14] reads the report JSON out of Stryker's HTML, split strings and braces inside strings included", () => {
    const html =
      '<script>app.report = {"files":{"a.ts":{"mutants":[{"id":"7","replacement":"\\"}{ at <"+"anonymous>","status":"Killed"}]}}};\nconst x = {};</script>';
    expect(extractReport(html)).toEqual({
      files: {
        "a.ts": { mutants: [{ id: "7", replacement: '"}{ at <anonymous>', status: "Killed" }] },
      },
    });
    expect(() => extractReport("<html></html>")).toThrow(/no Stryker report/);
    expect(() => extractReport('report = {"files":{')).toThrow(/cut short/);
  });

  it("[P3-14] replaces exactly the mutant's range (1-based, end exclusive), on any line", () => {
    const src = 'const A = "x";\nconst B = { a: "announcement" };\n';
    expect(
      applyMutant(src, {
        replacement: '""',
        location: { start: { line: 2, column: 16 }, end: { line: 2, column: 30 } },
      }),
    ).toBe('const A = "x";\nconst B = { a: "" };\n');
    expect(
      applyMutant(src, {
        replacement: "{}",
        location: { start: { line: 2, column: 11 }, end: { line: 2, column: 32 } },
      }),
    ).toBe('const A = "x";\nconst B = {};\n');
    expect(() =>
      applyMutant(src, {
        replacement: "",
        location: { start: { line: 9, column: 1 }, end: { line: 9, column: 2 } },
      }),
    ).toThrow(/outside the file/);
  });

  it("[P3-14] picks static mutants Stryker didn't detect, and scores like Stryker with hand kills counted", () => {
    const ms = [
      mutant({ id: "1", status: "Killed" }),
      mutant({ id: "2", status: "Timeout" }),
      mutant({ id: "3", status: "Survived", static: true }),
      mutant({ id: "4", status: "NoCoverage", static: true }),
      mutant({ id: "5", status: "Survived" }),
      mutant({ id: "6", status: "RuntimeError" }),
      mutant({ id: "7", status: "Killed", static: true }),
    ];
    expect(ms.filter(isStaticSurvivor).map((m) => m.id)).toEqual(["3", "4"]);
    // Stryker: 3 detected of 6 counted (the error is left out).
    expect(score(ms)).toBe(50);
    expect(score(ms, new Set(["3"]))).toBeCloseTo((4 / 6) * 100);
    // A hand kill of a non-survivor changes nothing.
    expect(score(ms, new Set(["1", "6"]))).toBe(50);
    expect(score([])).toBe(100);
  });
});

describe("[P3-14] --stryker: Stryker's exit vs the per-module verdict (KI-228)", () => {
  it("[P3-14] a finished run goes on to the static check whatever Stryker's break said", () => {
    expect(strykerOutcome(0, true)).toEqual({ proceed: true });
    expect(strykerOutcome(1, true)).toEqual({ proceed: true });
  });
  it("[P3-14] no report → fails with Stryker's code, never 0 (a killed run, or exit 0 without a report)", () => {
    expect(strykerOutcome(2, false)).toEqual({ proceed: false, exitCode: 2 });
    expect(strykerOutcome(null, false)).toEqual({ proceed: false, exitCode: 1 });
    expect(strykerOutcome(0, false)).toEqual({ proceed: false, exitCode: 1 });
  });
});

describe("[P3-14] a static survivor counts as killed only when a test failed (P3 close review M1)", () => {
  const json = (o: object) => JSON.stringify(o);
  it("[P3-14] a finished run with at least one failed test kills it", () => {
    expect(
      killedByRun({
        status: 1,
        signal: null,
        report: json({ numFailedTests: 1, numTotalTests: 9 }),
      }),
    ).toBe(true);
  });
  it("[P3-14] a passing run, 'No test files found', a transform error or a crash without a report doesn't", () => {
    expect(
      killedByRun({
        status: 0,
        signal: null,
        report: json({ numFailedTests: 0, numTotalTests: 9 }),
      }),
    ).toBe(false);
    // No test files: vitest exits 1 with nothing run.
    expect(
      killedByRun({
        status: 1,
        signal: null,
        report: json({ numFailedTests: 0, numTotalTests: 0 }),
      }),
    ).toBe(false);
    expect(killedByRun({ status: 1, signal: null, report: null })).toBe(false);
    // A transform/import error fails the suite, not a test.
    expect(
      killedByRun({
        status: 1,
        signal: null,
        report: json({ numFailedTests: 0, numFailedTestSuites: 1, numTotalTests: 0 }),
      }),
    ).toBe(false);
    expect(killedByRun({ status: 1, signal: null, report: "not json" })).toBe(false);
    expect(killedByRun({ status: 1, signal: null, report: json({ numFailedTests: "1" }) })).toBe(
      false,
    );
  });
  it("[P3-14] a timeout, a signal or a spawn error doesn't, whatever a stale report says", () => {
    const failed = json({ numFailedTests: 3 });
    expect(killedByRun({ status: null, signal: "SIGKILL", report: failed })).toBe(false);
    expect(
      killedByRun({ status: null, signal: null, error: new Error("spawn ENOENT"), report: failed }),
    ).toBe(false);
  });

  it("[P3-14] runRelated: a command that can't start is a spawn error, not a kill", async () => {
    const out = path.join(os.tmpdir(), `msc-${String(process.pid)}-enoent.json`);
    writeFileSync(out, JSON.stringify({ numFailedTests: 5 }));
    const run = await runRelated("x.ts", out, { command: ["/nonexistent/vitest-bin"] });
    expect(run.error).toBeInstanceOf(Error);
    // The stale report from an earlier mutant was removed first.
    expect(run.report).toBeNull();
    expect(killedByRun(run)).toBe(false);
  });

  it("[P3-14] runRelated: a run past its time limit is stopped and not a kill", async () => {
    const out = path.join(os.tmpdir(), `msc-${String(process.pid)}-timeout.json`);
    const run = await runRelated("x.ts", out, {
      command: [process.execPath, "-e", "setTimeout(() => {}, 30000)"],
      timeoutMs: 200,
    });
    expect(run.error?.message).toMatch(/timed out/);
    expect(killedByRun(run)).toBe(false);
  });

  it("[P3-14] runRelated reads the JSON reporter's file of a run that failed a test", async () => {
    const out = path.join(os.tmpdir(), `msc-${String(process.pid)}-fail.json`);
    // Stands in for vitest: writes the --outputFile= it is given and exits 1.
    const fake =
      "const a=process.argv.find(x=>x.startsWith('--outputFile='));require('fs').writeFileSync(a.slice(13),JSON.stringify({numFailedTests:2}));process.exit(1)";
    const run = await runRelated("x.ts", out, { command: [process.execPath, "-e", fake] });
    expect(run).toMatchObject({ status: 1, signal: null, report: '{"numFailedTests":2}' });
    expect(killedByRun(run)).toBe(true);
    rmSync(out, { force: true });
  });
});

describe("[P3-14] a stopped run puts the mutated file back (P3 close review LOW)", () => {
  it("[P3-14] SIGINT/SIGTERM write the tracked original back once; nothing tracked → nothing written", () => {
    const writes: Array<[string, string]> = [];
    const guard = restorer((file, text) => writes.push([file, text]));
    expect(guard.onSignal("SIGINT")).toBe(130);
    expect(writes).toEqual([]);
    guard.track("src/lib/a.ts", "original");
    expect(guard.onSignal("SIGTERM")).toBe(143);
    expect(writes).toEqual([["src/lib/a.ts", "original"]]);
    guard.track("src/lib/b.ts", "b");
    guard.clear();
    guard.onSignal("SIGINT");
    expect(writes).toHaveLength(1);
  });
});
