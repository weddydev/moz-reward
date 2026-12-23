/**
 * Runs one P5-11 load profile (docs/plans/p5-11.md; profiles in tests/load/lib/profiles.js):
 *
 *   BASE_URL=http://localhost:3000 LOAD_TOKENS_FILE=<file> pnpm exec tsx scripts/load-profile.ts <profile>
 *     [--allow-production --target-host app.mozrewards.com] [--check]
 *
 * peak2x | soak | spike | sse | scans | fanout | deploy-window. RATE, SCAN_RATE, DURATION, SSE_CONNECTIONS, RAMP and
 * FANOUT_MEMBERS make a run smaller (the result then says so). `--check` only runs the target guard.
 *
 * Guard first (scripts/lib/load-target.ts): this machine, or production with both flags and its maintenance page up;
 * staging never. Beside k6 it samples this machine's CPU (every 5 s), the queue lag (every 30 s, QUEUE_LAG = local |
 * off; `ssh` is staging's allowlisted command, so a production run records it from the System page instead), and for
 * `deploy-window` which build answers (every 5 s).
 * Writes k6.log, sse-hold.log, fanout.log, the JSON summaries and summary.txt to LOAD_OUT or
 * `.artifacts/P5-11/<profile>-<UTC stamp>/` (0700). Counts and timings only.
 * Exit 0 = finished with no error in our code (targets are recorded, never judged); 1 = problems; 2 = refused.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";
import { lagFrom, queueLagCommand } from "./lib/load-launch";
import {
  type CpuTimes,
  type ReleaseSample,
  cpuBusyPct,
  cpuTimes,
  profileResult,
} from "./lib/load-profile";
import {
  appHost,
  checkTarget,
  classifyHost,
  takeTargetFlags,
  targetHostOf,
  tunnelProblem,
} from "./lib/load-target";
import { type Done, run } from "./load-launch";
import { K6_IMAGE, k6Invocation } from "./load-smoke";
import { isDirectRun } from "../src/lib/is-direct-run";
import { chunkPaths } from "../tests/load/lib/next-actions.js";
import { type LoadProfile, profileFor } from "../tests/load/lib/profiles.js";

const CPU_EVERY_MS = 5_000;
const LAG_EVERY_MS = 30_000;
const RELEASE_EVERY_MS = 5_000;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls `take` at once and then every `everyMs` until `stop()`, which waits for the call in progress. */
function sampler(everyMs: number, take: () => Promise<void> | void): () => Promise<void> {
  const state = { on: true };
  const on = (): boolean => state.on;
  const loop = (async () => {
    while (on()) {
      await take();
      for (let waited = 0; waited < everyMs && on(); waited += 250) await pause(250);
    }
  })();
  return async () => {
    state.on = false;
    await loop;
  };
}

async function buildAnswering(baseUrl: string): Promise<string | null> {
  try {
    const res = await fetch(`${baseUrl}/`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 200) return null;
    const scripts = chunkPaths(await res.text())
      .sort()
      .join("\n");
    return createHash("sha256").update(scripts).digest("hex").slice(0, 8);
  } catch {
    return null;
  }
}

async function appAnswers(baseUrl: string): Promise<boolean> {
  const res = await fetch(`${baseUrl}/api/health/ready`, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  return res?.status === 200;
}

type Runs = { k6: Promise<Done> | null; sse: Promise<Done> | null; fanout: Promise<Done> | null };

function start(p: LoadProfile, baseUrl: string, outDir: string): Runs {
  const env: NodeJS.ProcessEnv = { ...process.env, BASE_URL: baseUrl, DURATION: p.duration };
  const runs: Runs = { k6: null, sse: null, fanout: null };
  if (p.mix > 0 || p.scan > 0) {
    const hasK6 = spawnSync("k6", ["version"], { stdio: "ignore" }).status === 0;
    if (!hasK6) console.warn(`[load] k6 not installed; using ${K6_IMAGE}`);
    const k6 = k6Invocation(
      hasK6,
      { ...env, PROFILE: p.name, SUMMARY_FILE: path.resolve(outDir, "k6-summary.json") },
      path.resolve("tests/load/launch.js"),
      process.getuid && process.getgid
        ? { uid: process.getuid(), gid: process.getgid() }
        : undefined,
    );
    runs.k6 = run(k6.cmd, k6.args, k6.env, true);
  }
  if (p.sse > 0)
    runs.sse = run(
      "pnpm",
      ["-s", "exec", "tsx", "tests/load/sse-hold.ts"],
      {
        ...env,
        SSE_CONNECTIONS: String(p.sse),
        SUMMARY_FILE: path.resolve(outDir, "sse-summary.json"),
      },
      true,
    );
  if (p.fanout > 0)
    runs.fanout = (async () => {
      const seeded = await run(
        "pnpm",
        ["-s", "load:seed", "seed", "--fanout", String(p.fanout)],
        env,
        true,
      );
      return seeded.code === 0
        ? run("pnpm", ["-s", "load:seed", "fanout"], env, true)
        : { code: seeded.code, out: seeded.out };
    })();
  return runs;
}

async function main(argv: readonly string[]): Promise<number> {
  const { flags, rest } = takeTargetFlags(argv);
  const checkOnly = rest.includes("--check");
  const [name = "", ...extra] = rest.filter((a) => a !== "--check");
  let profile: LoadProfile;
  try {
    if (extra.length > 0) throw new Error(`unknown argument ${extra[0] ?? ""}`);
    profile = profileFor(name, process.env);
  } catch (err) {
    console.error(`load-profile: ${(err as Error).message}`);
    return 2;
  }
  const baseUrl = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  const known = {
    production: appHost(readFileSync("infra/deploy/production.env", "utf8")),
    staging: appHost(readFileSync("infra/deploy/staging.env", "utf8")),
  };
  const refusal = await checkTarget(baseUrl, known, flags);
  if (refusal !== null) {
    console.error(`load-profile: refused: ${refusal}`);
    return 2;
  }
  const local = classifyHost(targetHostOf(baseUrl).host, known) === "local";
  if (checkOnly) {
    console.warn(`load-profile: target allowed (${local ? "this machine" : "production"})`);
    return 0;
  }
  if (profile.fanout > 0 && !local) {
    console.error(
      "load-profile: refused: the fan-out runs in the worker container (docs/plans/p5-11.md)",
    );
    return 2;
  }
  if (profile.fanout === 0 && !process.env.LOAD_TOKENS_FILE) {
    console.error("load-profile: needs LOAD_TOKENS_FILE (from `load-seed sessions`)");
    return 2;
  }
  if (profile.fanout === 0 && local) {
    // A tunnel to a real environment looks like this machine: its sessions carry the https-only cookie name.
    const problem = tunnelProblem(readFileSync(process.env.LOAD_TOKENS_FILE ?? "", "utf8"));
    if (problem !== null) {
      console.error(`load-profile: refused: ${problem}`);
      return 2;
    }
  }
  // Behind the maintenance page every request gets its 503 unless this client is let past it: never load that.
  if (!(await appAnswers(baseUrl))) {
    console.error(
      `load-profile: refused: ${baseUrl}/api/health/ready does not answer 200 to this client${local ? "" : " (no way past the maintenance page yet: docs/plans/p5-11.md)"}`,
    );
    return 2;
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const outDir = process.env.LOAD_OUT ?? path.join(".artifacts", "P5-11", `${name}-${stamp}`);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  const write = (file: string, text: string): void => {
    writeFileSync(path.join(outDir, file), text, { mode: 0o600 });
  };
  console.warn(
    `[load] ${name} → ${outDir} (${profile.duration}, mix ${String(profile.mix)}/s, scans ${String(profile.scan)}/s, streams ${String(profile.sse)}, fan-out ${String(profile.fanout)})`,
  );

  const cpu: number[] = [];
  let last: CpuTimes = cpuTimes(cpus());
  const lagCommand =
    local && process.env.QUEUE_LAG !== "off" ? queueLagCommand("local", () => "", "") : null;
  const lags: (number | null)[] = [];
  const releases: ReleaseSample[] = [];
  const wall0 = Date.now();
  const mono0 = process.hrtime.bigint();
  const stops = [
    sampler(CPU_EVERY_MS, () => {
      const now = cpuTimes(cpus());
      const busy = cpuBusyPct(last, now);
      if (busy !== null) cpu.push(busy);
      last = now;
    }),
    ...(lagCommand
      ? [
          sampler(LAG_EVERY_MS, async () => {
            const r = await run(lagCommand.file, lagCommand.args, process.env, false);
            lags.push(r.code === 0 ? lagFrom(r.out, "") : null);
          }),
        ]
      : []),
    ...(name === "deploy-window"
      ? [
          sampler(RELEASE_EVERY_MS, async () => {
            const at = Date.now();
            releases.push({ at, build: await buildAnswering(baseUrl) });
          }),
        ]
      : []),
  ];

  const runs = start(profile, baseUrl, outDir);
  const [k6, sse, fanout] = await Promise.all([runs.k6, runs.sse, runs.fanout]);
  const clock = {
    wallMs: Date.now() - wall0,
    monoMs: Number((process.hrtime.bigint() - mono0) / 1_000_000n),
  };
  await Promise.all(stops.map((stop) => stop()));

  if (k6) write("k6.log", k6.out);
  if (sse) write("sse-hold.log", sse.out);
  if (fanout) write("fanout.log", fanout.out);
  const result = profileResult({
    profile,
    k6,
    sse,
    fanout,
    lags: lagCommand ? lags : null,
    cpu,
    releases: name === "deploy-window" ? releases : null,
    clock,
  });
  write("summary.txt", `${result.lines.join("\n")}\n`);
  console.warn("");
  for (const line of result.lines) console.warn(line);
  return result.problems.length > 0 ? 1 : 0;
}

if (isDirectRun(import.meta.url))
  void main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`load-profile: failed: ${err instanceof Error ? err.message : "unknown"}`);
      process.exit(1);
    },
  );
