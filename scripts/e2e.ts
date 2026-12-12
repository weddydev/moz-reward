/**
 * `pnpm e2e` — Playwright against a PRODUCTION build (P0-14, TESTING §4: the evidence run).
 *   1. `next build` into `.next-e2e` with the E2E env (APP_ENV=test, NODE_ENV=production). The build is
 *      reused while the app's sources are unchanged (fingerprint below), so editing a spec costs no rebuild.
 *   2. `playwright test <args>`; playwright.config starts `next start` on :3100 (E2E_MODE=prod).
 * `pnpm e2e:dev` (`--dev`) runs the old `next dev` server instead: fast inner loop only, never evidence.
 * Flags: `--dev`, `--rebuild` (ignore the fingerprint), `--build-only`, `--visual`, `--parity` (the Molten parity projects, tests/parity), `--lighthouse` (only the
 * Lighthouse CI project, tests/perf). Everything else goes to Playwright.
 * Needs `pnpm services:up`. Never touches tsconfig.json (it already includes `.next-e2e/types`).
 * Without VAPID keys in the env, the build, the server and Playwright get a throwaway pair (KI-218, lib/e2e-vapid.ts).
 */
import "./load-env";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { e2eVapid } from "./lib/e2e-vapid";
import { runWatched, STEP_LIMITS } from "./lib/gate";
import { isDirectRun } from "../src/lib/is-direct-run";
import { e2eServerEnv } from "../tests/e2e/support/server-env";

export const E2E_DIST_DIR = ".next-e2e";
const STAMP = path.join(E2E_DIST_DIR, "e2e-build-stamp");
const LOG = path.join(".artifacts", "e2e", "build.log");
const require = createRequire(import.meta.url);
/** CLIs run with `node` directly (no shell), so arguments like `--grep "a b"` survive on Windows too. */
export const NEXT_CLI = require.resolve("next/dist/bin/next");
export const PLAYWRIGHT_CLI = require.resolve("@playwright/test/cli");

/** Paths that never change the built app: editing them must not force a rebuild. */
export const NON_BUILD_PATHSPECS = [
  ":!tests",
  ":!docs",
  ":!progress",
  ":!design",
  ":!.claude",
  ":!.github",
  ":!infra",
  ":!*.md",
];

function git(args: string[]): string {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

/**
 * Fingerprint of everything the build reads: tracked file blobs (index), unstaged edits, untracked files'
 * contents, and the E2E env. Anything else (a lockfile or config edit included) changes it.
 */
export function buildFingerprint(env: Record<string, string>): string {
  const h = createHash("sha256");
  h.update(git(["ls-files", "-s", "--", ".", ...NON_BUILD_PATHSPECS]));
  h.update(git(["diff", "HEAD", "--", ".", ...NON_BUILD_PATHSPECS]));
  const untracked = git([
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ".",
    ...NON_BUILD_PATHSPECS,
  ])
    .split("\n")
    .filter(Boolean)
    .sort();
  for (const f of untracked) {
    h.update(f);
    if (existsSync(f)) h.update(readFileSync(f));
  }
  h.update(JSON.stringify(env, Object.keys(env).sort()));
  return h.digest("hex");
}

/** Builds the E2E production bundle unless an identical one exists. Returns false if the build failed. */
export function ensureProductionBuild(opts: { force?: boolean } = {}): {
  ok: boolean;
  reused: boolean;
  seconds: number;
} {
  const env = e2eServerEnv();
  // The pair is checked against the env the build runs with (APP_ENV=test).
  const vapid = e2eVapid({ ...process.env, ...env });
  // The marker, never a key: a build is reused only with an inlined VAPID key from the same source (KI-218).
  const fingerprint = buildFingerprint({ ...env, E2E_VAPID: vapid.marker });
  const built = existsSync(path.join(E2E_DIST_DIR, "BUILD_ID")) && existsSync(STAMP);
  if (!opts.force && built && readFileSync(STAMP, "utf8") === fingerprint) {
    console.warn(`[e2e] production build reused (${E2E_DIST_DIR}, sources unchanged)`);
    return { ok: true, reused: true, seconds: 0 };
  }
  console.warn(`[e2e] next build → ${E2E_DIST_DIR} (APP_ENV=test, NODE_ENV=production)…`);
  mkdirSync(path.dirname(LOG), { recursive: true });
  const started = Date.now();
  // NODE_ENV is dropped so `next build` sets production itself (a stray NODE_ENV=test would leak into it).
  const buildEnv: NodeJS.ProcessEnv = {
    // One order for every E2E child (gate-task's e2eStep, the Playwright run below): runner env, pair, own values.
    ...process.env,
    ...vapid.add,
    ...env,
    NEXT_TELEMETRY_DISABLED: "1",
  };
  Reflect.deleteProperty(buildEnv, "NODE_ENV");
  // Under the gate watchdog: a hung build fails after STEP_LIMITS.build minutes instead of blocking.
  const r = runWatched(process.execPath, [NEXT_CLI, "build"], {
    env: buildEnv,
    timeoutMin: STEP_LIMITS.build,
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const output = r.output;
  writeFileSync(LOG, output);
  if (!r.ok) {
    const tail = output.trim().split("\n").slice(-30).join("\n");
    console.error(`[e2e] next build FAILED after ${seconds}s (full log: ${LOG})\n${tail}`);
    return { ok: false, reused: false, seconds };
  }
  // Written only after a successful build, so a failed or interrupted build is never reused.
  writeFileSync(STAMP, fingerprint);
  console.warn(`[e2e] production build ok in ${seconds}s`);
  return { ok: true, reused: false, seconds };
}

function main(): void {
  const args = process.argv.slice(2);
  const dev = args.includes("--dev");
  const force = args.includes("--rebuild");
  const buildOnly = args.includes("--build-only");
  // `--visual`: only the @visual snapshot tests (add `--update-snapshots` to accept a new look).
  const visual = args.includes("--visual");
  // `--lighthouse`: only the Lighthouse CI project (DESIGN §12 budgets, mobile, throttled).
  const lighthouse = args.includes("--lighthouse");
  // `--parity`: the Molten parity projects (PD-01); both browsers unless a --project is given.
  const parity = args.includes("--parity");
  const pwArgs = args.filter(
    (a) =>
      !["--dev", "--rebuild", "--build-only", "--visual", "--lighthouse", "--parity"].includes(a),
  );

  if (!dev && !process.env.E2E_BASE_URL) {
    const build = ensureProductionBuild({ force });
    if (!build.ok) process.exit(1);
    if (buildOnly) process.exit(0);
  }
  const r = spawnSync(
    process.execPath,
    [
      PLAYWRIGHT_CLI,
      "test",
      ...(visual ? ["--grep", "@visual"] : []),
      ...(lighthouse ? ["--project", "lighthouse"] : []),
      // `=` form: `--project` takes several values, so a spec path after `--project parity-webkit` was read as a
      // project name. A caller's own `--project x` or `--project=x` replaces the pair.
      ...(parity && !args.some((a) => a === "--project" || a.startsWith("--project="))
        ? ["--project=parity-chromium", "--project=parity-webkit"]
        : []),
      ...pwArgs,
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        // The same throwaway VAPID pair as the build (one per process), for the server Playwright starts.
        ...e2eVapid({ ...process.env, ...e2eServerEnv() }).add,
        E2E_MODE: dev ? "dev" : "prod",
        ...(visual ? { VISUAL: "1" } : {}),
        ...(lighthouse ? { LIGHTHOUSE: "1" } : {}),
        ...(parity ? { PARITY: "1" } : {}),
      },
    },
  );
  process.exit(r.status ?? 1);
}

if (isDirectRun(import.meta.url)) main();
