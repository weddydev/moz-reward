/**
 * The P5-11 restart test (docs/plans/p5-11.md): restarts one web replica, the worker, redis-queue and Postgres in turn
 * and records how long each takes to be healthy again (target ≤ 2 min, strict). Run it beside a load profile.
 *
 *   pnpm exec tsx scripts/load-restart.ts                       # dry run: prints the steps, touches nothing
 *   VPS_SSH_USER=<you> pnpm exec tsx scripts/load-restart.ts --execute --allow-production --target-host app.mozrewards.com
 *   pnpm exec tsx scripts/load-restart.ts --project mozp511x --lock <file> --execute     # a throwaway local stack
 *
 * Production only behind its maintenance page (scripts/lib/load-target.ts); staging never. Refused while a deploy
 * runs: each restart takes moz-deploy's own lock, and a Deploy workflow in progress or queued on GitHub counts too.
 * Healthy = docker says so (the worker: its own "worker.started" line since the restart) and, on production, the app's
 * health endpoint answers 200 for this client.
 * Exit 0 = every service back in time (or a dry run), 1 = late, not back or stopped early, 2 = refused.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { adminUsers, runFile, sshTarget, vpsHost } from "./lib/gate-staging";
import {
  GIVE_UP_SEC,
  LOCK_BUSY,
  RESTART_STEPS,
  type RestartStep,
  type RestartTarget,
  type StepResult,
  WORKER_STARTED,
  containerName,
  healthOf,
  lockCheck,
  logsCommand,
  notReady,
  projectRefusal,
  restartArgs,
  restartCommand,
  resultLines,
  statusCommand,
} from "./lib/load-restart";
import { appHost, checkTarget, takeTargetFlags } from "./lib/load-target";
import { isDirectRun } from "../src/lib/is-direct-run";

const POLL_MS = 1_000;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Why no restart may start now, or null: a deploy running on the host, or one going or waiting on GitHub. */
async function deployRefusal(target: RestartTarget): Promise<string | null> {
  const lock = lockCheck(target);
  const held = await runFile(lock.file, lock.args);
  if (held.code === LOCK_BUSY) return "a deploy (moz-deploy) is running on the target";
  if (held.code !== 0) return `could not read the deploy lock (exit ${String(held.code)})`;
  if (target.kind === "local") return null;
  for (const status of ["in_progress", "queued", "waiting"]) {
    const runs = await runFile("gh", [
      "run",
      "list",
      "--workflow",
      "deploy.yml",
      "--status",
      status,
      "--json",
      "databaseId",
      "--jq",
      "length",
    ]);
    if (runs.code !== 0) return "could not read the Deploy workflow's runs on GitHub";
    if (runs.stdout.trim() !== "0") return `a Deploy workflow run is ${status.replace("_", " ")}`;
  }
  return null;
}

async function answers(url: string): Promise<boolean> {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) }).catch(
    () => null,
  );
  return res?.status === 200;
}

async function healthyAgain(
  target: RestartTarget,
  step: RestartStep,
  baseUrl: string | null,
  elapsedSec: number,
): Promise<boolean> {
  const status = statusCommand(target);
  const ps = await runFile(status.file, status.args);
  if (ps.code !== 0) return false;
  const health = healthOf(ps.stdout, containerName(target, step));
  if (health !== "healthy" && health !== "running") return false;
  if (step.service === "worker") {
    const logs = logsCommand(target, step, elapsedSec);
    const out = await runFile(logs.file, logs.args);
    if (!`${out.stdout}${out.stderr}`.includes(WORKER_STARTED)) return false;
  }
  return baseUrl === null || answers(`${baseUrl}/api/health/${step.probe}`);
}

async function main(argv: readonly string[]): Promise<number> {
  const { flags, rest } = takeTargetFlags(argv);
  const args = restartArgs(rest);
  if ("error" in args) {
    console.error(`load-restart: ${args.error}`);
    return 2;
  }
  const refuse = (why: string): number => {
    console.error(`load-restart: refused: ${why}`);
    return 2;
  };
  const project = projectRefusal(args.project);
  if (project !== null) return refuse(project);

  if (!args.execute) {
    console.warn(`load-restart: dry run for ${args.project} (nothing is restarted)`);
    for (const [i, s] of RESTART_STEPS.entries())
      console.warn(
        `  ${String(i + 1)}. docker restart ${args.project}-${s.container}, then wait for /api/health/${s.probe} (at most ${String(GIVE_UP_SEC)} s)`,
      );
    console.warn("  before each: no deploy running, every service up. Add --execute to run it.");
    return 0;
  }

  let target: RestartTarget;
  let baseUrl: string | null = null;
  if (args.lock !== null) target = { kind: "local", project: args.project, lock: args.lock };
  else {
    const known = {
      production: appHost(readFileSync("infra/deploy/production.env", "utf8")),
      staging: appHost(readFileSync("infra/deploy/staging.env", "utf8")),
    };
    baseUrl = `https://${known.production}`;
    const refusal = await checkTarget(baseUrl, known, flags);
    if (refusal !== null) return refuse(refusal);
    target = {
      kind: "production",
      project: "moz-production",
      ssh: sshTarget(
        process.env,
        adminUsers(readdirSync(path.join("infra", "host", "files", "admins"))),
        vpsHost(readFileSync(path.join(".github", "workflows", "deploy.yml"), "utf8")),
      ),
      knownHosts: path.resolve("infra", "host", "known_hosts"),
    };
    // Without a way past the maintenance page no health endpoint answers, and every step would read as not back.
    if (!(await answers(`${baseUrl}/api/health/ready`)))
      return refuse("this client can't reach the app behind the maintenance page");
  }

  const results: StepResult[] = [];
  for (const step of RESTART_STEPS) {
    const deploy = await deployRefusal(target);
    const status = statusCommand(target);
    const ps = await runFile(status.file, status.args);
    const down = ps.code === 0 ? notReady(ps.stdout, target) : ["docker ps failed"];
    const stop =
      deploy ?? (down.length > 0 ? `not healthy before the step: ${down.join(", ")}` : null);
    if (stop !== null) {
      if (results.length === 0) return refuse(stop);
      console.error(`load-restart: stopped before ${step.service}: ${stop}`);
      break;
    }
    console.warn(`restart: ${step.service} at ${new Date().toISOString()}`);
    const started = process.hrtime.bigint();
    const elapsed = (): number => Number((process.hrtime.bigint() - started) / 1_000_000n) / 1000;
    const command = restartCommand(target, step);
    const restarted = await runFile(command.file, command.args);
    if (restarted.code !== 0) {
      console.error(
        restarted.code === LOCK_BUSY
          ? `load-restart: stopped before ${step.service}: a deploy started`
          : `load-restart: docker restart ${step.service} failed (exit ${String(restarted.code)})`,
      );
      break;
    }
    let healthySec: number | null = null;
    while (healthySec === null && elapsed() < GIVE_UP_SEC) {
      if (await healthyAgain(target, step, baseUrl, elapsed())) healthySec = elapsed();
      else await pause(POLL_MS);
    }
    results.push({ service: step.service, healthySec });
    if (healthySec === null) break;
  }
  const { pass, lines } = resultLines(results);
  for (const line of lines) console.warn(line);
  return pass ? 0 : 1;
}

if (isDirectRun(import.meta.url))
  void main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`load-restart: failed: ${err instanceof Error ? err.message : "unknown"}`);
      process.exit(1);
    },
  );
