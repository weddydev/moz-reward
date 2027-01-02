/**
 * `pnpm gate:phase` — the one heavy gate (TESTING §4, P0-14). Runs LOCALLY (no Actions minutes).
 * Every step either runs, or — when it applies to this phase but its tooling or target doesn't exist yet —
 * reports NOT VERIFIED, which fails the gate: no gate is ever "pending". Steps that only start in a later
 * phase (e.g. Lighthouse from P1) are listed as "from Pn" and don't count.
 * Unlike gate:task it does not stop at the first failure: a phase gate reports everything at once.
 * The demo (§8.7) and the developer's `pnpm backup:verify` (H-29) are run by /phase-complete, not here.
 * Two parts (P2-16): `--part local` (every step on this machine) and `--part staging` (k6 smoke with queue lag, ZAP
 * baseline, reconciliation, rollback rehearsal; in parallel mode only inside this lane's `pnpm parallel staging
 * freeze`). No `--part` runs both. `--out .artifacts/<dir>` keeps the staging reports (default
 * `.artifacts/<task>/gate-phase`). A phase gate needs both parts green.
 * Env for the staging part: STAGING_URL, STAGING_BASIC_AUTH_USER/PASSWORD, VPS_SSH_USER (your own VPS admin user),
 * ADMIN_COOKIE_FILE (System page read), and for k6 LOAD_TOKENS_FILE / SHOP_CODE (tests/load/smoke.js).
 */
import "./load-env";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { E2E_DIST_DIR, ensureProductionBuild } from "./e2e";
import { checkParts, e2eStep, linuxE2eStep, nextUntickedTask } from "./gate-task";
import {
  commandStep,
  GATE_DIR,
  STEP_LIMITS,
  summarise,
  treeState,
  treeStep,
  vitestStep,
  type StepResult,
} from "./lib/gate";
import {
  adminUsers,
  freezeCheck,
  k6Step,
  parseGateArgs,
  reconciliationStep,
  rollbackStep,
  runFile,
  sshTarget,
  stagingMissing,
  vpsHost,
  zapStep,
  type GatePart,
  type StagingDeps,
} from "./lib/gate-staging";
import { isDirectRun } from "../src/lib/is-direct-run";
import { NO_VERDICT } from "../tests/e2e/support/cpu-throttle";

export type PhaseStep = {
  name: string;
  /** First phase the step applies to (P0 = always). */
  from: number;
  /** Why it can't run yet (tooling not built / no target); null when it can run. */
  missing: () => string | null;
  run: () => StepResult | Promise<StepResult>;
  /** Which `--part` runs it (default local). */
  part?: "local" | "staging";
};

export const phaseNumber = (id: string | null): number => Number(/^P(\d)/.exec(id ?? "")?.[1] ?? 9);

/** Runs or reports each step of the chosen part; never stops early. */
export async function runPhaseSteps(
  steps: PhaseStep[],
  phase: number,
  part: GatePart = "all",
): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const s of steps) {
    if (s.from > phase || !inPart(s, part)) {
      continue; // listed in the summary footer instead
    }
    const missing = s.missing();
    if (missing) {
      results.push({ name: s.name, status: "not-verified", seconds: 0, note: missing });
      continue;
    }
    console.warn(`[gate:phase] ${s.name}…`);
    results.push(await s.run());
  }
  return results;
}

export const inPart = (s: PhaseStep, part: GatePart): boolean =>
  part === "all" || (s.part ?? "local") === part;

/** Smoke targets (TESTING §4 "Smoke"; P2 brief AC3): 200 VUs for 5 minutes, queue lag < 60 s, sampled each minute. */
export const SMOKE = Object.freeze({ vus: "200", duration: "5m", sampleMs: 60_000, maxLagSec: 60 });

/**
 * The staging part. `blocked` is checked before any step runs (missing inputs, no freeze); each step then reports
 * its own NOT VERIFIED reason (no VPS_SSH_USER, no admin cookie, no previous release).
 */
export function stagingSteps(deps: StagingDeps, blocked: () => string | null): PhaseStep[] {
  const env = deps.env;
  return [
    {
      name: "k6 smoke (staging)",
      from: 0,
      part: "staging",
      missing: blocked,
      run: () =>
        k6Step(
          deps,
          { file: "pnpm", args: ["-s", "test:load:smoke"] },
          {
            ...SMOKE,
            vus: env.VUS ?? SMOKE.vus,
            duration: env.DURATION ?? SMOKE.duration,
          },
        ),
    },
    {
      name: "ZAP baseline (staging)",
      from: 0,
      part: "staging",
      missing: blocked,
      run: () => zapStep(deps),
    },
    {
      name: "reconciliation clean",
      from: 0,
      part: "staging",
      missing: blocked,
      run: () => reconciliationStep(deps),
    },
    {
      name: "rollback rehearsal (staging)",
      from: 1,
      part: "staging",
      missing: blocked,
      run: () => rollbackStep(deps),
    },
  ];
}

/** PARALLEL.md as main has it (the freeze lives there), or null outside a git checkout. */
function mainParallelMd(): string | null {
  spawnSync("git", ["fetch", "-q", "origin", "main"], { stdio: "ignore", shell: false });
  const r = spawnSync("git", ["show", "origin/main:progress/PARALLEL.md"], {
    encoding: "utf8",
    shell: false,
  });
  return r.status === 0 ? r.stdout : null;
}

function liveStagingDeps(outDir: string): StagingDeps {
  return {
    run: runFile,
    env: process.env,
    outDir,
    target: () =>
      sshTarget(
        process.env,
        adminUsers(readdirSync(path.join("infra", "host", "files", "admins"))),
        vpsHost(readFileSync(path.join(".github", "workflows", "deploy.yml"), "utf8")),
      ),
    knownHosts: path.resolve("infra", "host", "known_hosts"),
    fetch: globalThis.fetch,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (line) => {
      console.warn(`[gate:phase] ${line}`);
    },
  };
}

/**
 * Where the E2E steps' browsers run. On a Linux host (the WSL laptop) in the Linux Playwright container, as in
 * gate:task: the `-linux` visual baselines are the container's rendering, and host browsers there starve each
 * other (KI-96, KI-97). The Mac keeps its own browsers and its darwin baselines. P2-16 gate, 6 Dec.
 */
export const e2eInContainer = (platform: NodeJS.Platform): boolean => platform === "linux";

/**
 * Workers for the 5-project E2E step (KI-77, P4-10 criterion 1). Playwright's default (half the cores) drove the
 * Mac to load ~31 on 10 cores during gate:phase, and each run failed different specs that passed alone (Redis
 * command timeouts, slow `res.text()`). Three keeps the laptop responsive; CI's own worker count is unchanged.
 */
export const GATE_PHASE_E2E_WORKERS = 3;

export const fullE2eArgs = (): string[] => ["--workers", String(GATE_PHASE_E2E_WORKERS)];

function steps(checkScript: string): PhaseStep[] {
  const runE2e = e2eInContainer(process.platform) ? linuxE2eStep : e2eStep;
  const always = (): null => null;
  const list: PhaseStep[] = checkParts(checkScript).map((script) => ({
    name: script,
    from: 0,
    missing: always,
    run: () =>
      script === "test:unit"
        ? vitestStep("test-unit", ["--project", "unit"])
        : commandStep(script, "pnpm", [script]),
  }));
  list.push(
    {
      name: "test-int",
      from: 0,
      missing: always,
      run: () =>
        vitestStep(
          "test-int",
          ["--project", "integration", "--project", "integration-exclusive"],
          STEP_LIMITS.integration,
        ),
    },
    {
      name: "coverage thresholds",
      from: 0,
      missing: always,
      run: () =>
        commandStep(
          "coverage thresholds",
          "pnpm",
          ["test:coverage"],
          undefined,
          STEP_LIMITS.coverage,
        ),
    },
    {
      name: "test:titles --strict",
      from: 0,
      missing: always,
      run: () => commandStep("test:titles --strict", "pnpm", ["test:titles", "--strict"]),
    },
    {
      name: "production build",
      from: 0,
      missing: always,
      run: () => {
        const b = ensureProductionBuild();
        return { name: "production build", status: b.ok ? "pass" : "fail", seconds: b.seconds };
      },
    },
    {
      name: "check:bundle",
      from: 0,
      missing: always,
      run: () => commandStep("check:bundle", "pnpm", ["check:bundle", E2E_DIST_DIR]),
    },
    {
      // Includes the console/network/axe guard, axe on every route and the visual snapshots.
      name: "e2e (5 projects)",
      from: 0,
      missing: always,
      run: () => runE2e("e2e (5 projects)", fullE2eArgs(), {}, STEP_LIMITS.e2eFull),
    },
    {
      // @fps (frame-rate budgets) too: once per phase here, nightly on CI (DECISIONS 22 Nov). A host too slow to
      // emulate the reference device skips them with its score as the reason; CI's nightly verdict stands.
      name: "e2e perf (5 projects, 1 worker)",
      from: 0,
      missing: always,
      run: () => {
        const name = "e2e perf (5 projects, 1 worker)";
        const r = runE2e(name, ["--grep", "@perf|@fps", "--workers", "1"], {
          PERF: "1",
          FPS: "1",
        });
        const file = path.join(GATE_DIR, `${name.replace(/\W+/g, "-")}.json`);
        const skips = existsSync(file) ? cpuSkips(JSON.parse(readFileSync(file, "utf8"))) : 0;
        return skips > 0
          ? {
              ...r,
              status: "fail",
              note: `${String(skips)} throttled spec(s) skipped: this host can't emulate the reference device; run gate:phase on a faster host (the Mac)`,
            }
          : r;
      },
    },
    {
      // Only the modules changed since the last passed phase gate, with the unit tests (`lib/mutation-scope.ts`).
      name: "mutation (rules modules)",
      from: 0,
      missing: always,
      run: () =>
        commandStep(
          "mutation (rules modules)",
          "pnpm",
          ["test:mutation"],
          undefined,
          STEP_LIMITS.mutation,
        ),
    },
    {
      name: "live providers (require all)",
      from: 0,
      missing: always,
      run: () => requireAll(vitestStep("live-providers", ["--config", "vitest.live.config.mts"])),
    },
    {
      // DESIGN §12 budgets, mobile throttled, on the production build (tests/perf; P1-02).
      name: "Lighthouse CI",
      from: 1,
      missing: () => null,
      run: () =>
        e2eStep(
          "Lighthouse CI",
          ["--project", "lighthouse"],
          { LIGHTHOUSE: "1" },
          STEP_LIMITS.lighthouse,
        ),
    },
  );
  return list;
}

/** Phase gate rule (TESTING §7): a live provider skipped for missing keys is NOT VERIFIED, never a pass. */
export function requireAll(r: StepResult): StepResult {
  if (r.status !== "pass" || !r.counts || r.counts.skipped === 0) return r;
  return {
    ...r,
    status: "not-verified",
    note: `${r.counts.skipped} provider check(s) skipped for missing keys`,
  };
}

type ReportNode = {
  suites?: ReportNode[];
  specs?: Array<{
    tests?: Array<{
      annotations?: Array<{ type: string; description?: string }>;
      results?: Array<{ annotations?: Array<{ type: string; description?: string }> }>;
    }>;
  }>;
};

/**
 * Throttled specs this host skipped because it can't emulate the reference device (tests/e2e/support/cpu-throttle.ts).
 * gate:phase fails on any: the phase gate must carry a frame-rate verdict (PD-A close review M2), so a too-slow host
 * hands the phase gate to one that can (the Mac).
 */
export function cpuSkips(report: unknown): number {
  let n = 0;
  const walk = (node: ReportNode): void => {
    for (const child of node.suites ?? []) walk(child);
    for (const spec of node.specs ?? [])
      for (const t of spec.tests ?? []) {
        const notes = [
          ...(t.annotations ?? []),
          ...(t.results ?? []).flatMap((r) => r.annotations ?? []),
        ];
        if (notes.some((a) => a.type === "skip" && (a.description ?? "").includes(NO_VERDICT)))
          n += 1;
      }
  };
  if (report && typeof report === "object") walk(report);
  return n;
}

async function main(): Promise<void> {
  const args = parseGateArgs(process.argv.slice(2));
  // The phase gate's E2E run includes the visual snapshots (TESTING §4); see playwright.config grepInvert.
  process.env.VISUAL = "1";
  const before = treeState();
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const current = nextUntickedTask(readFileSync(path.join("docs", "PHASES.md"), "utf8"));
  const phase = phaseNumber(current);
  console.warn(
    `[gate:phase] phase P${phase} (next unticked task ${current ?? "none"}), part ${args.part}`,
  );
  const outDir = args.out ?? path.join(".artifacts", current ?? "gate-phase", "gate-phase");
  mkdirSync(outDir, { recursive: true });
  const gitUser = spawnSync("git", ["config", "user.name"], { encoding: "utf8", shell: false });
  // Read once: the freeze must hold when the staging part starts (it is released only by its holder).
  let verdict: string | null | undefined;
  const blocked = (): string | null =>
    (verdict ??=
      stagingMissing(process.env) ?? freezeCheck(mainParallelMd(), gitUser.stdout.trim()));
  const all = [
    ...steps(pkg.scripts.check ?? ""),
    ...stagingSteps(liveStagingDeps(outDir), blocked),
  ];
  const results = await runPhaseSteps(all, phase, args.part);
  results.push(treeStep(before));
  const later = all.filter((s) => s.from > phase).map((s) => `${s.name} (from P${s.from})`);
  if (later.length > 0) console.warn(`[gate:phase] not applicable yet: ${later.join("; ")}`);
  if (args.part !== "all")
    console.warn(
      `[gate:phase] part ${args.part} only: the phase gate also needs --part ${args.part === "local" ? "staging" : "local"} green`,
    );
  process.exit(summarise("gate:phase", results));
}

if (isDirectRun(import.meta.url))
  main().catch((err: unknown) => {
    console.error(`[gate:phase] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
