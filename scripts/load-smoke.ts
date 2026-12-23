/**
 * `pnpm test:load:smoke` — runs tests/load/smoke.js with a local `k6` if installed, otherwise with the
 * pinned grafana/k6 Docker image (no install needed). Env: BASE_URL, VUS, DURATION, SHOP_CODE, the staging
 * basic-auth pair, LOAD_TOKENS_FILE and ADMIN_COOKIE_FILE (tests/load/smoke.js header). `k6Invocation` also
 * runs tests/load/launch.js for `pnpm test:load:launch` (scripts/load-launch.ts; its env names are passed too).
 * Secrets never reach a command line (F1, P2-16): Docker gets `-e NAME` (the value comes from this process's
 * environment), and the token/cookie files are mounted read-only and read by k6's `open()`.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { isDirectRun } from "../src/lib/is-direct-run";

// Pinned by digest (ENGINEERING §14); same image as .github/workflows/scheduled.yml.
export const K6_IMAGE =
  "grafana/k6:1.0.0@sha256:f21270290d702cbf0a7d6ba5d7ed100b63bcb233b558b885ed787547b3488279";

/** Passed by name only; plain settings and secrets alike. */
export const PASS_ENV = [
  "BASE_URL",
  "VUS",
  "DURATION",
  "SHOP_CODE",
  "STAGING_BASIC_AUTH_USER",
  "STAGING_BASIC_AUTH_PASSWORD",
  // tests/load/launch.js (P2-16 step I)
  "RATE",
  "SCAN_RATE",
  "SCAN_START",
  "SCAN_DURATION",
  "PROBES",
  // tests/load/launch.js with a P5-11 profile (scripts/load-profile.ts)
  "PROFILE",
  // P2-16 step N: the run's expected source IPv4 (setup() aborts unless Cloudflare sees exactly it).
  "LOAD_TEST_IP",
] as const;
/** Files k6 reads with open(): env name → path inside the container. */
export const FILE_ENV = {
  LOAD_TOKENS_FILE: "/secrets/load-tokens.json",
  ADMIN_COOKIE_FILE: "/secrets/admin-cookie",
} as const;

export type K6Invocation = { cmd: string; args: string[]; env: NodeJS.ProcessEnv };

/**
 * The k6 command for `script` (a file in tests/load): no shell, and no environment value ever in `args` (only
 * names, paths and fixed flags). `SUMMARY_FILE` (the launch test's JSON summary) is written through a writable
 * mount of its folder, as the calling user (`ids`), so the file isn't root's.
 */
export function k6Invocation(
  hasK6: boolean,
  env: Readonly<NodeJS.ProcessEnv>,
  script: string,
  ids?: { uid: number; gid: number },
): K6Invocation {
  if (hasK6) {
    const local: NodeJS.ProcessEnv = { ...env };
    for (const name of [...Object.keys(FILE_ENV), "SUMMARY_FILE"])
      if (env[name]) local[name] = path.resolve(env[name]);
    return { cmd: "k6", args: ["run", script], env: local };
  }
  // Inside Docker, "localhost" is the container; reach the host app via host.docker.internal.
  const child: NodeJS.ProcessEnv = {
    ...env,
    BASE_URL: (env.BASE_URL ?? "http://localhost:3000").replace(
      /\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/,
      "//host.docker.internal",
    ),
  };
  const args = ["run", "--rm", "-i", "--add-host=host.docker.internal:host-gateway"];
  if (ids) args.push("--user", `${String(ids.uid)}:${String(ids.gid)}`);
  for (const name of PASS_ENV) if (child[name]) args.push("-e", name);
  for (const [name, inside] of Object.entries(FILE_ENV)) {
    const file = env[name];
    if (!file) continue;
    args.push("-v", `${path.resolve(file)}:${inside}:ro`, "-e", name);
    child[name] = inside;
  }
  if (env.SUMMARY_FILE) {
    const summary = path.resolve(env.SUMMARY_FILE);
    args.push("-v", `${path.dirname(summary)}:/out`, "-e", "SUMMARY_FILE");
    child.SUMMARY_FILE = `/out/${path.basename(summary)}`;
  }
  args.push(
    "-v",
    `${path.dirname(script)}:/scripts:ro`,
    K6_IMAGE,
    "run",
    `/scripts/${path.basename(script)}`,
  );
  return { cmd: "docker", args, env: child };
}

function main(): number {
  const script = path.resolve("tests/load/smoke.js");
  // No shell: k6 is a real executable on every OS. A Windows .cmd shim fails to spawn and falls back to Docker.
  const hasK6 = spawnSync("k6", ["version"], { stdio: "ignore" }).status === 0;
  // As the calling user: the token file is 0600 (F1), which k6's own image user can't read.
  const run = k6Invocation(
    hasK6,
    process.env,
    script,
    process.getuid && process.getgid ? { uid: process.getuid(), gid: process.getgid() } : undefined,
  );
  if (!hasK6) console.warn(`[load] k6 not installed; using ${K6_IMAGE}`);
  const result = spawnSync(run.cmd, run.args, { stdio: "inherit", env: run.env, shell: false });
  return result.status ?? 1;
}

if (isDirectRun(import.meta.url)) process.exit(main());
