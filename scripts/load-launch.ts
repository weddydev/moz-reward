/**
 * `pnpm test:load:launch` (P2-16 step I, AC4): the launch-tier load test. Runs k6 `tests/load/launch.js` and
 * `tests/load/sse-hold.ts` at the same time, samples the queue lag every 30 s (scripts/lib/load-launch.ts), and
 * writes `k6.log`, `sse-hold.log`, both JSON summaries and `summary.txt` (counts and timings; the basic-auth value
 * scrubbed) to `.artifacts/P2-16/load/launch-<UTC stamp>/` (or LOAD_OUT). Exit 0 = launch: pass.
 *
 * Env: BASE_URL, LOAD_TOKENS_FILE (from `load-seed sessions`), STAGING_BASIC_AUTH_USER/_PASSWORD, k6's RATE,
 * DURATION, SCAN_RATE, SCAN_START, SCAN_DURATION, PROBES, sse-hold's SSE_CONNECTIONS, RAMP, PROBE_EVERY;
 * QUEUE_LAG = ssh | local | off (default by BASE_URL), VPS_SSH_USER for ssh. Step N runs it against staging in a
 * freeze, with the load seed and its sessions around it (seed, sessions, this, `remove` in a trap).
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adminUsers, basicAuthValue, scrubSecrets, sshTarget, vpsHost } from "./lib/gate-staging";
import {
  lagFrom,
  launchOutDir,
  launchVerdict,
  queueLagCommand,
  queueLagMode,
} from "./lib/load-launch";
import { K6_IMAGE, k6Invocation } from "./load-smoke";
import { isDirectRun } from "../src/lib/is-direct-run";

const LAG_EVERY_MS = 30_000;
const MAX_LAG_SEC = 60;

export type Done = { code: number; out: string };

/** Runs a command without a shell, keeping its combined output (also echoed when `echo`). */
export function run(
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  echo: boolean,
): Promise<Done> {
  return new Promise((resolve) => {
    const child = spawn(file, [...args], { env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const take = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      out += text;
      if (echo) process.stderr.write(text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (err) => {
      resolve({ code: 127, out: `${out}\n${err.message}` });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, out });
    });
  });
}

async function main(): Promise<number> {
  const env = process.env;
  const baseUrl = (env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  if (!env.LOAD_TOKENS_FILE) {
    console.error("load-launch: needs LOAD_TOKENS_FILE (from `load-seed sessions`)");
    return 2;
  }
  const mode = queueLagMode(env, baseUrl);
  const outDir = launchOutDir(env, new Date());
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  const secrets =
    env.STAGING_BASIC_AUTH_USER && env.STAGING_BASIC_AUTH_PASSWORD
      ? [
          env.STAGING_BASIC_AUTH_PASSWORD,
          basicAuthValue(env.STAGING_BASIC_AUTH_USER, env.STAGING_BASIC_AUTH_PASSWORD).slice(6),
        ]
      : [];
  const write = (file: string, text: string): void => {
    writeFileSync(path.join(outDir, file), scrubSecrets(text, secrets), { mode: 0o600 });
  };

  const lagCmd =
    mode === "off"
      ? null
      : queueLagCommand(
          mode,
          () =>
            sshTarget(
              env,
              adminUsers(readdirSync(path.join("infra", "host", "files", "admins"))),
              vpsHost(readFileSync(path.join(".github", "workflows", "deploy.yml"), "utf8")),
            ),
          path.resolve("infra", "host", "known_hosts"),
        );

  const script = path.resolve("tests/load/launch.js");
  const hasK6 = spawnSync("k6", ["version"], { stdio: "ignore" }).status === 0;
  if (!hasK6) console.warn(`[load] k6 not installed; using ${K6_IMAGE}`);
  const k6 = k6Invocation(
    hasK6,
    { ...env, BASE_URL: baseUrl, SUMMARY_FILE: path.resolve(outDir, "k6-summary.json") },
    script,
    process.getuid && process.getgid ? { uid: process.getuid(), gid: process.getgid() } : undefined,
  );
  console.warn(`[load] launch test → ${outDir} (queue lag: ${mode})`);

  const wall0 = Date.now();
  const mono0 = process.hrtime.bigint();
  const k6Run = run(k6.cmd, k6.args, k6.env, true);
  const sseRun = run(
    "pnpm",
    ["-s", "exec", "tsx", "tests/load/sse-hold.ts"],
    { ...env, BASE_URL: baseUrl, SUMMARY_FILE: path.resolve(outDir, "sse-summary.json") },
    true,
  );

  const lags: (number | null)[] | null = lagCmd ? [] : null;
  const sampling = { running: true };
  // Read through a call: the flag flips while the loop awaits, which TS's narrowing can't see.
  const running = (): boolean => sampling.running;
  const sample = async (): Promise<void> => {
    if (!lagCmd || !lags) return;
    const r = await run(lagCmd.file, lagCmd.args, env, false);
    lags.push(r.code === 0 ? lagFrom(r.out, "") : null);
  };
  const sampler = (async () => {
    while (running()) {
      await sample();
      for (let waited = 0; waited < LAG_EVERY_MS && running(); waited += 1_000)
        await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  })();

  const [k6Done, sseDone] = await Promise.all([k6Run, sseRun]);
  const clock = {
    wallMs: Date.now() - wall0,
    monoMs: Number((process.hrtime.bigint() - mono0) / 1_000_000n),
  };
  sampling.running = false;
  await sampler;
  await sample();

  write("k6.log", k6Done.out);
  write("sse-hold.log", sseDone.out);
  const verdict = launchVerdict({
    k6Code: k6Done.code,
    k6Out: k6Done.out,
    sseCode: sseDone.code,
    sseOut: sseDone.out,
    lags,
    maxLagSec: MAX_LAG_SEC,
    clock,
  });
  write("summary.txt", `${verdict.lines.join("\n")}\n`);
  for (const line of verdict.lines) console.warn(line);
  return verdict.pass && verdict.notVerified.length === 0 ? 0 : 1;
}

if (isDirectRun(import.meta.url))
  void main().then((code) => {
    process.exit(code);
  });
