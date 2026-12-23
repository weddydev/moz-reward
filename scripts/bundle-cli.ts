/**
 * `pnpm bundle:cli` (P0-15, C-21): bundles the worker and the host CLIs into `dist/cli/<name>.mjs`, so the
 * runtime image needs no tsx, no dev dependencies and no source tree. The web server is Next's standalone
 * output; these bundles sit beside it in /app and resolve their few externals from its traced node_modules.
 *   - `server-only` maps to the package's empty module, exactly like scripts/server-only-hook.mjs (the worker
 *     renders emails, which the react-server condition forbids).
 *   - Every module of a bundle shares the bundle's import.meta.url, so only the entry keeps its
 *     `isDirectRun(import.meta.url)` guard; any other guard becomes `false` (demo-credentials imports seed.ts,
 *     whose main() must not run). Proven in bundle-cli.test.ts and by running the bundles in the image.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { build, type Plugin } from "esbuild";
import { isDirectRun } from "../src/lib/is-direct-run";

export const CLI_ENTRIES = {
  worker: "src/worker/index.ts",
  /** The worker starts it per image job (src/server/images/thread.ts resolves it beside worker.mjs). */
  "image-thread": "src/server/images/thread-entry.ts",
  /** P3-04: the worker starts it per banner render (src/server/images/banner-render.ts, beside worker.mjs). */
  "banner-render": "src/server/images/banner-child.ts",
  relay: "scripts/relay.ts",
  "keys-reencrypt": "scripts/keys-reencrypt.ts",
  /** P5-14: phone lookup values after a BLIND_INDEX_KEY rotation (RUNBOOK §62). */
  "keys-rehash": "scripts/keys-rehash.ts",
  "integrity-check": "scripts/integrity-check.ts",
  /** P5-07 step C: the audit chain against the write-once bucket, now (RUNBOOK §43). */
  "audit-verify": "scripts/audit-verify.ts",
  /** P2-16 step H: staging load-test data and sessions (refused unless APP_ENV=staging and LOAD_SEED_ALLOWED=1). */
  "load-seed": "scripts/load-seed.ts",
  /** P2-16: queue backlog for the staging k6 smoke's queue-lag check (gate:phase --part staging). */
  "queue-lag": "scripts/queue-lag.ts",
  /** P5-11: outbox, queue and integrity counts before and after a load or restart run; read-only, every environment. */
  "load-reconcile": "scripts/load-reconcile.ts",
  /** P4-08 C-312: staging fraud-flag latency probe (`node cli/fraud-latency.mjs --make-awards 20`, RUNBOOK §38). */
  "fraud-latency": "scripts/fraud-latency.ts",
  migrate: "src/server/db/migrate.ts",
  seed: "src/server/db/seed.ts",
  "demo-credentials": "scripts/demo-credentials.ts",
  /** P5-07 step E: the sealed break-glass owner, `create` (stdin) / `remove --confirm` (RUNBOOK "Break-glass account"). */
  "break-glass": "scripts/break-glass.ts",
  "demo-signin-check": "scripts/demo-signin-check.ts",
  /** P5-12 step D: the synthetic checks (`moz-deploy synthetic <env>`, its timer, the production smoke). */
  "synthetic-check": "scripts/synthetic-check.ts",
  /**
   * TEMPORARY (T-34, P6-01): the one-off move of the UK demo shops (docs/plans/fu-B-p601tool.md). In every image,
   * because the import (step D) runs on production; the staging commands refuse production themselves.
   */
  "shop-move": "scripts/shop-move.ts",
} as const;

/**
 * Native packages stay external: they load a per-platform `.node` binary. Each is also used by the web
 * server, so Next's file tracing puts it in the standalone node_modules (checked by running the bundles); sharp
 * through Next's image optimiser (P2-05; `next.config` keeps it traced).
 */
export const EXTERNAL = ["@node-rs/argon2", "sharp"];

const GUARD = "isDirectRun(import.meta.url)";
const norm = (p: string): string => path.resolve(p).replaceAll("\\", "/").toLowerCase();

export function guardDirectRun(source: string, file: string, entry: string): string {
  return norm(file) === norm(entry)
    ? source
    : source.replaceAll(GUARD, "false /* bundled: not the entry */");
}

/** pdfkit's lazy `require$1('#standard-fonts/…')` calls as plain requires esbuild bundles. */
export function pdfkitFontRequires(source: string): string {
  const out = source.replaceAll("require$1('#standard-fonts/", "require('#standard-fonts/");
  if (out === source)
    throw new Error("pdfkit no longer loads fonts via require$1: re-check MOZREWARDS-D");
  return out;
}

function cliPlugin(entry: string): Plugin {
  const empty = path.join(
    path.dirname(createRequire(import.meta.url).resolve("server-only")),
    "empty.js",
  );
  return {
    name: "moz-cli",
    setup(b) {
      b.onResolve({ filter: /^server-only$/ }, () => ({ path: empty }));
      // pdfkit loads its standard fonts through createRequire(import.meta.url), which esbuild can't follow
      // (MOZREWARDS-D): a plain require lets esbuild resolve them through pdfkit's own `imports` map and
      // bundle them, as the receipt PDF's Helvetica needs.
      b.onLoad({ filter: /[\\/]pdfkit[\\/]js[\\/]pdfkit\.node\.mjs$/ }, async (args) => ({
        contents: pdfkitFontRequires(await readFile(args.path, "utf8")),
        loader: "js",
      }));
      b.onLoad({ filter: /[\\/](src|scripts)[\\/].*\.tsx?$/ }, async (args) => {
        const source = await readFile(args.path, "utf8");
        return {
          contents: guardDirectRun(source, args.path, entry),
          loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
        };
      });
    },
  };
}

// CommonJS dependencies inside an ESM bundle still call require/__dirname.
const BANNER = [
  'import { createRequire as __mozCreateRequire } from "node:module";',
  'import { fileURLToPath as __mozFileURLToPath } from "node:url";',
  "const require = __mozCreateRequire(import.meta.url);",
  "const __filename = __mozFileURLToPath(import.meta.url);",
  'const __dirname = __mozFileURLToPath(new URL(".", import.meta.url));',
].join("\n");

const count = (source: string, text: string): number => source.split(text).length - 1;
/** Calls only: the bundled definition (`function isDirectRun(`) is not a guard. */
const directRunCalls = (source: string): number =>
  count(source, "isDirectRun(") - count(source, "function isDirectRun(");

/**
 * A guard written differently from GUARD would survive the rewrite and run another CLI's main() (security
 * review P0-15): the bundle must hold exactly the entry's own direct-run calls.
 */
export function strayGuardProblem(entrySource: string, bundle: string): string | null {
  const expected = directRunCalls(entrySource);
  const found = directRunCalls(bundle);
  return found === expected
    ? null
    : `${String(found)} isDirectRun( calls in the bundle, expected ${String(expected)} (the entry's own)`;
}

/**
 * Package-private `#subpath` specifiers left in a runtime require/import (MOZREWARDS-D). Node resolves them
 * against the package.json scope of the calling file, and in a bundle that is the bundle's own scope
 * (/app/package.json in the image), which has none of the dependency's `imports`: each one throws at runtime.
 */
export function unresolvedSubpathImports(bundle: string): string[] {
  const found = bundle.matchAll(/\b(?:require[\w$]*|import)\(\s*["'](#[^"'\s]+)["']\s*\)/g);
  return [...found].map((m) => m[1] ?? "");
}

/** Builds one CLI bundle; fails on a stray direct-run guard or a `#subpath` left for runtime. */
export async function bundleOne(entry: string, outfile: string): Promise<void> {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    tsconfig: "tsconfig.json",
    external: EXTERNAL,
    banner: { js: BANNER },
    plugins: [cliPlugin(path.resolve(entry))],
    logLevel: "warning",
    legalComments: "none",
  });
  const bundle = await readFile(outfile, "utf8");
  const stray = strayGuardProblem(await readFile(entry, "utf8"), bundle);
  if (stray) throw new Error(`${outfile}: ${stray}`);
  const unresolved = unresolvedSubpathImports(bundle);
  if (unresolved.length > 0) {
    throw new Error(`${outfile}: unresolved package #imports at runtime: ${unresolved.join(", ")}`);
  }
}

/**
 * CLIs a production image never contains (P2-16 H: the load seed mints sessions; security review MEDIUM 3). The
 * fraud latency probe mints staff, owner and customer scopes and refuses production itself (P4-08 S9); it stays out
 * of a production image as well.
 */
export const STAGING_ONLY_CLIS: readonly string[] = ["load-seed", "fraud-latency"];

/** Build environments whose images may carry the staging-only CLIs; anything else (production, a typo) may not. */
const STAGING_ONLY_ALLOWED: ReadonlySet<string | undefined> = new Set([
  "staging",
  "test",
  "local",
  undefined,
]);

/**
 * The bundles for an image built with this APP_ENV (the Dockerfile's build arg, default production): the
 * staging-only CLIs only for staging, test, local or a plain laptop build (unset); fails closed on anything else.
 */
export function cliEntriesFor(appEnv: string | undefined): [string, string][] {
  return Object.entries(CLI_ENTRIES).filter(
    ([name]) => STAGING_ONLY_ALLOWED.has(appEnv) || !STAGING_ONLY_CLIS.includes(name),
  );
}

export async function bundleCli(
  outDir = "dist/cli",
  appEnv: string | undefined = process.env.APP_ENV,
): Promise<void> {
  const entries = cliEntriesFor(appEnv);
  for (const [name, entry] of entries) {
    await bundleOne(entry, path.join(outDir, `${name}.mjs`));
  }
  console.warn(
    `[bundle:cli] ${String(entries.length)} bundles in ${outDir} (APP_ENV ${appEnv ?? "unset"})`,
  );
}

if (isDirectRun(import.meta.url)) {
  bundleCli().catch((err: unknown) => {
    console.error("[bundle:cli] failed:", err);
    process.exit(1);
  });
}
