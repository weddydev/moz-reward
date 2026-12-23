/**
 * The P5-11 restart test's plan and commands (docs/plans/p5-11.md): one web replica, the worker, redis-queue and
 * Postgres restarted in turn while load runs, each timed until it is healthy again. Pure; scripts/load-restart.ts runs
 * them. Two targets only: production over SSH, or a throwaway local stack whose project name starts `mozp511`
 * (never `moz-rewards`, the developers' own services, and never staging, which has no way in here).
 */
export const RESTART_STEPS = [
  { service: "web-1", container: "web-1-1", probe: "ready" },
  { service: "worker", container: "worker-1", probe: "worker" },
  { service: "redis-queue", container: "redis-queue-1", probe: "ready" },
  { service: "postgres", container: "postgres-1", probe: "ready" },
] as const;
export type RestartStep = (typeof RESTART_STEPS)[number];

/** Healthy again within this (P5-11: the RUNBOOK recovery target, default ≤ 2 min). Strict. */
export const RECOVERY_TARGET_SEC = 120;
/** Stop waiting for one service after this; the steps after it are not run. */
export const GIVE_UP_SEC = 300;
/** `flock` exits with this when a moz-deploy run holds the lock. */
export const LOCK_BUSY = 75;
/** Every moz-deploy command holds this lock while it runs (infra/host/moz-deploy). */
export const DEPLOY_LOCK = "/run/lock/moz-deploy.lock";

export type RestartTarget =
  | { kind: "production"; project: "moz-production"; ssh: string; knownHosts: string }
  | { kind: "local"; project: string; lock: string };

const LOCAL_PROJECT = /^mozp511[a-z0-9]*$/;

/** Why this project may not be restarted, or null. */
export function projectRefusal(project: string): string | null {
  if (project === "moz-production" || LOCAL_PROJECT.test(project)) return null;
  return project.startsWith("moz-staging")
    ? "staging is never restarted by this tool: shop owners use it every day"
    : "the project must be moz-production, or a throwaway local stack named mozp511…";
}

export const containerName = (t: RestartTarget, step: RestartStep): string =>
  `${t.project}-${step.container}`;

type Command = { file: string; args: string[] };

/** The command as it runs on the target: over SSH with sudo, or here. Fixed words only, no shell metacharacter. */
function onTarget(t: RestartTarget, words: readonly string[]): Command {
  if (words.some((w) => !/^[A-Za-z0-9_./:={}^-]+$/.test(w)))
    throw new Error("refused command word");
  if (t.kind === "local") return { file: words[0] ?? "", args: words.slice(1) };
  if (!/^[a-z][a-z0-9-]*@\d{1,3}(?:\.\d{1,3}){3}$/.test(t.ssh))
    throw new Error("refused ssh target");
  return {
    file: "ssh",
    args: [
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      `UserKnownHostsFile=${t.knownHosts}`,
      "-o",
      "ConnectTimeout=20",
      "-T",
      t.ssh,
      "--",
      "sudo",
      ...words,
    ],
  };
}

const lockOf = (t: RestartTarget): string => (t.kind === "local" ? t.lock : DEPLOY_LOCK);

/** Exits {@link LOCK_BUSY} while a deploy (or any other moz-deploy command) runs, else 0. */
export const lockCheck = (t: RestartTarget): Command =>
  onTarget(t, ["flock", "-n", "-E", String(LOCK_BUSY), lockOf(t), "true"]);

/** The restart itself holds the deploy lock, so a deploy can't start in the middle of it, nor it in a deploy's. */
export const restartCommand = (t: RestartTarget, step: RestartStep): Command =>
  onTarget(t, [
    "flock",
    "-n",
    "-E",
    String(LOCK_BUSY),
    lockOf(t),
    "docker",
    "restart",
    containerName(t, step),
  ]);

/** Name and status of the project's containers (`docker ps`, never `inspect`: that would print the environment). */
export const statusCommand = (t: RestartTarget): Command =>
  onTarget(t, [
    "docker",
    "ps",
    "-a",
    "--filter",
    `name=^${t.project}-`,
    "--format",
    "{{.Names}}={{.Status}}",
  ]);

/** The worker's own line once every queue, the relay and the schedules run (src/worker/index.ts). */
export const WORKER_STARTED = "worker.started";

/**
 * The container's log since the restart began. The worker has no docker health check, and `/api/health/worker` stays
 * 200 for up to 3 min on its last heartbeat, so only this shows the new process is up. `sinceSec` is relative: the
 * host reads it by its own clock.
 */
export const logsCommand = (t: RestartTarget, step: RestartStep, sinceSec: number): Command =>
  onTarget(t, [
    "docker",
    "logs",
    "--since",
    `${String(Math.ceil(sinceSec))}s`,
    containerName(t, step),
  ]);

export type Health = "healthy" | "running" | "starting" | "unhealthy" | "down";

export function healthOf(statusOutput: string, container: string): Health {
  const line = statusOutput
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${container}=`))
    ?.slice(container.length + 1);
  if (!line?.startsWith("Up ")) return "down";
  if (line.includes("(healthy)")) return "healthy";
  if (line.includes("(health: starting)")) return "starting";
  if (line.includes("(unhealthy)")) return "unhealthy";
  // No health check on the container (the worker): running is all docker can say, the HTTP probe says the rest.
  return "running";
}

/** The steps whose containers aren't all up: the test starts from a healthy stack or not at all. */
export function notReady(statusOutput: string, t: RestartTarget): string[] {
  return RESTART_STEPS.map((s) => containerName(t, s)).filter((c) => {
    const h = healthOf(statusOutput, c);
    return h !== "healthy" && h !== "running";
  });
}

export type StepResult = {
  service: string;
  /** null: not healthy when the tool gave up. */
  healthySec: number | null;
};

export function resultLines(results: readonly StepResult[]): { pass: boolean; lines: string[] } {
  const late = results.filter((r) => r.healthySec === null || r.healthySec > RECOVERY_TARGET_SEC);
  const missing = RESTART_STEPS.slice(results.length).map((s) => s.service);
  const pass = late.length === 0 && missing.length === 0;
  return {
    pass,
    lines: [
      ...results.map((r) =>
        r.healthySec === null
          ? `restart: ${r.service} NOT healthy after ${String(GIVE_UP_SEC)} s`
          : `restart: ${r.service} healthy after ${r.healthySec.toFixed(1)} s (target ≤ ${String(RECOVERY_TARGET_SEC)} s) ${r.healthySec > RECOVERY_TARGET_SEC ? "LATE" : "met"}`,
      ),
      ...missing.map((s) => `restart: ${s} not run`),
      `restart: ${pass ? "PASS" : "FAIL"}`,
    ],
  };
}

export type RestartArgs = { project: string; execute: boolean; lock: string | null };

/** `[--project <name>] [--execute] [--lock <file>]`; the lock file only for a local stack. */
export function restartArgs(argv: readonly string[]): RestartArgs | { error: string } {
  const usage =
    "usage: load-restart [--project moz-production | mozp511… --lock <file>] [--execute] [--allow-production --target-host <host>]";
  const out: RestartArgs = { project: "moz-production", execute: false, lock: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === "--execute") out.execute = true;
    else if ((arg === "--project" || arg === "--lock") && value !== undefined) {
      if (arg === "--project") out.project = value;
      else out.lock = value;
      i += 1;
    } else return { error: usage };
  }
  if ((out.project === "moz-production") !== (out.lock === null)) return { error: usage };
  return out;
}
