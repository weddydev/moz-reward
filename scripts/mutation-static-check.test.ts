import { describe, expect, it } from "vitest";
import {
  applyMutant,
  extractReport,
  isStaticSurvivor,
  type Mutant,
  score,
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
