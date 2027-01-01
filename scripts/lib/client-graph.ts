/**
 * P5-08 step D: which packages a "use client" module pulls into the browser, read from the source (no build).
 *
 * Follows value imports and re-exports (`import type` / `export type` are erased and skipped) through `@/` and
 * relative paths. A "use server" module stops the walk: the browser gets only a reference to its actions, never its
 * code. The bundler would tree-shake an unused import, so this is the stricter view: a package reachable here is
 * one a later edit can ship without noticing. Used by `src/lib/client-bundle.guard.test.ts`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"] as const;
/** `import x from "y"`, `import "y"`, `export { x } from "y"`, `export * from "y"`; never `import type` / `export type`. */
const IMPORT = /^\s*(?:import|export)\s+(?!type[\s{])(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
const DIRECTIVE = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use (client|server)["']/;

export const directiveOf = (source: string): "client" | "server" | null =>
  (DIRECTIVE.exec(source)?.[1] as "client" | "server" | undefined) ?? null;

/** Value-import specifiers of one module, in source order. */
export function importSpecifiers(source: string): string[] {
  return [...source.matchAll(IMPORT)].map((m) => m[1] ?? "");
}

/** The file a local specifier points at, or null for a package (or a path that doesn't exist). */
export function resolveLocal(root: string, from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(root, "src", spec.slice(2));
  else if (spec.startsWith("./") || spec.startsWith("../"))
    base = path.resolve(path.dirname(from), spec);
  else return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  return null;
}

/** The package a bare specifier names (`@scope/name` or `name`), else null. */
export function packageOf(spec: string): string | null {
  if (spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("node:")) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec);
}

export type Reach = { pkg: string; via: string[] };

/**
 * Every package in `watch` reachable from `entry`, each with the first import chain that reaches it (repo-relative
 * paths, entry first). `read` is injectable for tests.
 */
export function packagesReached(
  root: string,
  entry: string,
  watch: readonly string[],
  read: (file: string) => string = (f) => readFileSync(f, "utf8"),
): Reach[] {
  const found = new Map<string, string[]>();
  const seen = new Set<string>();
  const walk = (file: string, chain: string[]): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = read(file);
    const here = [...chain, path.relative(root, file)];
    if (chain.length > 0 && directiveOf(source) === "server") return;
    for (const spec of importSpecifiers(source)) {
      const pkg = packageOf(spec);
      if (pkg !== null) {
        if (watch.includes(pkg) && !found.has(pkg)) found.set(pkg, here);
        continue;
      }
      const next = resolveLocal(root, file, spec);
      if (next !== null) walk(next, here);
    }
  };
  walk(entry, []);
  return [...found].map(([pkg, via]) => ({ pkg, via }));
}

/** Every source file reachable from `entry` the same way (repo-relative, entry included). */
export function filesReached(root: string, entry: string): string[] {
  const seen = new Set<string>();
  packagesReached(root, entry, [], (file) => {
    seen.add(path.relative(root, file).split(path.sep).join("/"));
    return readFileSync(file, "utf8");
  });
  return [...seen].sort();
}
