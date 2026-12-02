import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, matchesGlob, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * KI-130: the production image builds from a context `.dockerignore` trims (infra/, docs/, tests/ …). App code
 * that imports a file outside `src/` that the context leaves out builds fine locally and on every wip CI run, and
 * fails only in main's image job (P2-05 `infra/cdn/headers.json`, 2 Dec 2026). This pins the rule in `pnpm check`.
 */

const ROOT = resolve(import.meta.dirname, "..");
/** What `next build && tsx scripts/bundle-cli.ts` compiles inside the image (Dockerfile build stage). */
const ENTRY_DIRS = ["src"];
const ENTRY_FILES = ["scripts/bundle-cli.ts"];
const SOURCE = /\.(ts|tsx|mts|mjs|js)$/;
const TEST = /\.test\.(ts|tsx)$/;
const SPEC = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx"];

/** Docker's rule: the last matching line wins; a line matches a path or any of its parent directories. */
function inBuildContext(path: string, dockerignore: string): boolean {
  const lines = dockerignore
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  const parts = path.split("/");
  const prefixes = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  let included = true;
  for (const line of lines) {
    const negated = line.startsWith("!");
    // Go filepath.Match plus `**` over root-relative paths; node's glob reads `*`, `?` and `**` the same way.
    const pattern = (negated ? line.slice(1) : line).replace(/^\/+|\/+$/g, "");
    if (prefixes.some((p) => matchesGlob(p, pattern))) included = negated;
  }
  return included;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SOURCE.test(name) && !TEST.test(name) ? [full] : [];
  });
}

function resolveSpec(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Every file outside src/ that the image's build sources import by a relative path. */
function importsOutsideSrc(): { importer: string; target: string }[] {
  const files = [
    ...ENTRY_DIRS.flatMap((d) => walk(join(ROOT, d))),
    ...ENTRY_FILES.map((f) => join(ROOT, f)),
  ];
  const found: { importer: string; target: string }[] = [];
  for (const file of files) {
    for (const m of readFileSync(file, "utf8").matchAll(SPEC)) {
      const target = resolveSpec(file, m[1] ?? "");
      if (target === null) continue;
      const rel = relative(ROOT, target);
      if (!rel.startsWith("src/")) found.push({ importer: relative(ROOT, file), target: rel });
    }
  }
  return found;
}

describe("[KI-130] production image build context", () => {
  const dockerignore = readFileSync(join(ROOT, ".dockerignore"), "utf8");

  it("[KI-130] every file outside src/ that app code imports is in the Docker build context", () => {
    const imports = importsOutsideSrc();
    // The scan itself works: the CDN headers file and the env loader are known imports.
    expect(imports.map((i) => i.target)).toEqual(
      expect.arrayContaining(["infra/cdn/headers.json", "scripts/load-env.ts"]),
    );
    const missing = imports.filter((i) => !inBuildContext(i.target, dockerignore));
    expect(missing, "re-include these in .dockerignore with a `!path` line").toEqual([]);
  });

  it("[KI-130] the .dockerignore reading follows Docker's last-match-wins and parent-directory rules", () => {
    const rules = "infra\n!infra/caddy\n*.md\n.env*\n!.env.example\ntwa/\n";
    expect(inBuildContext("infra/cdn/headers.json", rules)).toBe(false);
    expect(inBuildContext("infra/caddy/Caddyfile", rules)).toBe(true);
    expect(inBuildContext("README.md", rules)).toBe(false);
    expect(inBuildContext("docs/README.md", rules)).toBe(true); // root-level glob, as Docker reads it
    expect(inBuildContext(".env.local", rules)).toBe(false);
    expect(inBuildContext(".env.example", rules)).toBe(true);
    expect(inBuildContext("twa/app.keystore", rules)).toBe(false);
    expect(inBuildContext("scripts/load-env.ts", rules)).toBe(true);
    expect(inBuildContext("infra/cdn/headers.json", `${rules}!infra/cdn/headers.json\n`)).toBe(
      true,
    );
  });

  it("[KI-130] local secrets stay out of the context at any depth; the public Caddy CA and .env.example stay in", () => {
    for (const secret of [
      ".env.local",
      "scripts/.env.local",
      "src/x.key",
      "infra/caddy/origin.pem",
      "a/.npmrc",
      "b/c.jks",
    ]) {
      expect(inBuildContext(secret, dockerignore), secret).toBe(false);
    }
    for (const kept of [
      ".env.example",
      "infra/caddy/cloudflare-origin-pull-ca.pem",
      "infra/cdn/headers.json",
    ]) {
      expect(inBuildContext(kept, dockerignore), kept).toBe(true);
    }
  });
});
