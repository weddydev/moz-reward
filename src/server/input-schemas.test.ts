import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CONTENT_SETTING_INPUTS } from "@/lib/content-settings";
import type * as ActionTemplate from "@/server/actionTemplate";
import { inputSchemaProblems } from "../../tests/support/input-schema";

/**
 * C-231 / SECURITY_REPORT 4.1: every `defineAction` / `defineRoute` input schema refuses unknown keys and bounds
 * every string, list and number (SECURITY §4). The definitions are found in the source with the TypeScript AST, their modules
 * are loaded with a recording template, and both lists must match, so an action or route can't be missed.
 */

/** `<action name>` → `<path>: <problem>` → why it is safe. An entry that no longer applies fails the test. */
const EXEMPT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "content.setting.save": {
    "value: `unknown` accepts input this sweep can't bound":
      "its shape depends on `key`: `saveContentSetting` refuses a role that can't edit the key, then parses it with CONTENT_SETTING_INPUTS[key], which the test below sweeps",
  },
};

type Kind = "defineAction" | "defineRoute";
const captured = vi.hoisted(() => [] as { kind: Kind; name: string; input: unknown }[]);

vi.mock("@/server/actionTemplate", async (importOriginal) => {
  const real = await importOriginal<typeof ActionTemplate>();
  const record =
    (kind: Kind, define: (spec: never) => unknown) =>
    (spec: { name: string; input: unknown }): unknown => {
      captured.push({ kind, name: spec.name, input: spec.input });
      return define(spec as never);
    };
  return {
    ...real,
    defineAction: record("defineAction", real.defineAction),
    defineRoute: record("defineRoute", real.defineRoute),
  };
});

const root = path.resolve(import.meta.dirname, "../..");
const TEMPLATE = "src/server/actionTemplate.ts";

type Found = { kind: Kind; name: string };
type Scan = { found: Found[]; problems: string[] };

/** Every definition in one file, plus any use of the template that the sweep couldn't follow. */
function scan(file: string, source: string): Scan {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: Found[] = [];
  const problems: string[] = [];
  const where = (n: ts.Node): string =>
    `${file}:${String(sf.getLineAndCharacterOfPosition(n.getStart()).line + 1)}`;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      /(^|\/)actionTemplate$/.test(node.moduleSpecifier.text)
    ) {
      if (ts.isExportDeclaration(node) && !node.isTypeOnly)
        problems.push(`${where(node)}: re-exports the action template`);
      const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
      if (named && ts.isNamespaceImport(named))
        problems.push(`${where(node)}: imports the action template as a namespace`);
      if (named && ts.isNamedImports(named))
        for (const el of named.elements)
          if (el.propertyName) problems.push(`${where(el)}: renames ${el.propertyName.text}`);
      return;
    }
    if (ts.isIdentifier(node) && (node.text === "defineAction" || node.text === "defineRoute")) {
      const call = node.parent;
      const spec = ts.isCallExpression(call) && call.expression === node ? call.arguments[0] : null;
      const name =
        spec && ts.isObjectLiteralExpression(spec)
          ? spec.properties.find(
              (p): p is ts.PropertyAssignment =>
                ts.isPropertyAssignment(p) && p.name.getText() === "name",
            )?.initializer
          : undefined;
      if (name && ts.isStringLiteral(name)) found.push({ kind: node.text, name: name.text });
      else problems.push(`${where(node)}: ${node.text} without a literal spec and name`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { found, problems };
}

const sources = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((f) => `src/${f.replace(/\\/g, "/")}`)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== TEMPLATE)
  .sort();

const scans = sources.flatMap((file) => {
  const source = readFileSync(path.join(root, file), "utf8");
  // The template is only reachable by its module name, whatever the import looks like.
  return source.includes("actionTemplate") || /define(Action|Route)/.test(source)
    ? [{ file, ...scan(file, source) }]
    : [];
});

const key = (d: Found): string => `${d.kind} ${d.name}`;

describe("[P5-14] every action and route input is strict and bounded (C-231, SECURITY §4)", () => {
  beforeAll(async () => {
    for (const { file, found } of scans)
      if (found.length > 0)
        await import(/* @vite-ignore */ pathToFileURL(path.join(root, file)).href);
  }, 120_000);

  it("reaches every definition in the source", () => {
    expect(scans.flatMap((s) => s.problems)).toEqual([]);
    const inSource = scans.flatMap((s) => s.found).map(key);
    expect(inSource.length).toBeGreaterThan(150); // the scan really found them
    expect(new Set(inSource).size).toBe(inSource.length); // names are unique
    expect(captured.map(key).sort()).toEqual([...inSource].sort());
  });

  it("refuses unknown keys and bounds every string, list and number", () => {
    const bad: string[] = [];
    const used = new Set<string>();
    for (const { name, input } of captured) {
      for (const { path: at, problem } of inputSchemaProblems(input as z.ZodType)) {
        const id = `${at}: ${problem}`;
        if (EXEMPT[name]?.[id]) used.add(`${name} ${id}`);
        else bad.push(`${name} → ${id}`);
      }
    }
    expect(bad).toEqual([]);
    const listed = Object.entries(EXEMPT).flatMap(([n, e]) =>
      Object.keys(e).map((p) => `${n} ${p}`),
    );
    expect(listed.filter((e) => !used.has(e))).toEqual([]); // no stale exemption
  });

  it("the content settings' per-key schemas (the one exemption) are strict and bounded", () => {
    const bad = Object.entries(CONTENT_SETTING_INPUTS).flatMap(([k, schema]) =>
      inputSchemaProblems(schema).map((p) => `${k} → ${p.path}: ${p.problem}`),
    );
    expect(bad).toEqual([]);
  });

  it("guard: a deliberately loose definition is caught", () => {
    const loose = z.object({ shopId: z.uuid(), note: z.string().min(1), n: z.number().int() });
    expect(inputSchemaProblems(loose).map((p) => `${p.path}: ${p.problem}`)).toEqual([
      "(root): object accepts unknown keys",
      "note: string without an upper bound",
      "n: number without a minimum",
      "n: number without a maximum",
    ]);
  });

  it.each([
    ["an alias import", 'import { defineAction as d } from "@/server/actionTemplate";'],
    ["a namespace import", 'import * as t from "@/server/actionTemplate";'],
    ["a re-export", 'export { defineAction } from "@/server/actionTemplate";'],
    ["an alias variable", "const make = defineAction;"],
    ["a computed name", "export const a = defineAction({ name: id, input: x });"],
    ["a spec held elsewhere", "export const a = defineRoute(spec);"],
  ])("guard: %s can't hide a definition", (_what, source) => {
    expect(scan("src/x.ts", source).problems).toHaveLength(1);
  });
});
