import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * KI-84: Playwright reads an array option in `test.use({ guardAllow: [a, b] })` as `[value, options]`, so the guard
 * gets one RegExp instead of a list and every test in the file fails ("re.test is not a function"), or a pattern is
 * silently dropped. It recurred in P1-14's KI-129 fix (2 Dec 2026), found only on CI; this pins it in `pnpm check`.
 */

const ROOT = resolve(import.meta.dirname, "../..");
const E2E = join(ROOT, "tests/e2e");

function specs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return specs(full);
    return e.name.endsWith(".ts") ? [full] : [];
  });
}

/** `guardAllow: [ … ]` array literals with more than one element, as "file:line (n items)". */
function multiItemGuardAllow(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === "guardAllow" &&
      ts.isArrayLiteralExpression(node.initializer) &&
      node.initializer.elements.length > 1 &&
      // The fixture's own `[default, { option: true }]` tuple (tests/e2e/support/test.ts) is the one legal shape.
      !ts.isObjectLiteralExpression(node.initializer.elements[1] ?? node)
    ) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(
        `${relative(ROOT, file)}:${String(line + 1)} (${String(node.initializer.elements.length)} items)`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("[P0-14] KI-84: E2E guardAllow option", () => {
  it("[P0-14] KI-84: every guardAllow array in tests/e2e holds exactly one pattern (alternation, not a list)", () => {
    const bad = specs(E2E).flatMap((f) => multiItemGuardAllow(f, readFileSync(f, "utf8")));
    expect(bad, "join the patterns into one RegExp with (?:a|b|c) (KI-84)").toEqual([]);
    // Parses every E2E spec's AST: over 5 s under coverage on the WSL laptop (KI-127).
  }, 30_000);

  it("[P0-14] KI-84: the scan flags a multi-pattern array and passes a single pattern", () => {
    const two = "test.use({ guardAllow: [/^a$/, /^b$/] });";
    const one = "test.use({ guardAllow: [/^(?:a|b)$/] });";
    expect(multiItemGuardAllow(join(E2E, "x.spec.ts"), two)).toEqual([
      "tests/e2e/x.spec.ts:1 (2 items)",
    ]);
    expect(multiItemGuardAllow(join(E2E, "x.spec.ts"), one)).toEqual([]);
    expect(
      multiItemGuardAllow(join(E2E, "x.ts"), "const f = { guardAllow: [[], { option: true }] };"),
    ).toEqual([]);
  });
});
