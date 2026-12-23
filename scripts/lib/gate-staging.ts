/**
 * `gate:phase --part staging` (P2-16 step G; TESTING §4): the staging steps of the phase gate — ZAP baseline,
 * reconciliation clean, rollback rehearsal, and the k6 smoke's queue-lag sampling. Security design F1 (5 Dec,
 * binding): the staging compose project is hard-coded and production is refused; every process is spawned without
 * a shell, with an argument array; remote commands are fixed strings from one allowlist (SHAs only after
 * `^[0-9a-f]{40}$`); `env`, `docker inspect` and `compose config` are never run remotely; integrity output is kept
 * to counts and ids; basic auth reaches ZAP through a 0600 env file and k6 through `-e NAME`; reports are scrubbed
 * of cookies and the basic-auth secret before they are written.
 * SSH: `VPS_SSH_USER` (your own admin user on the VPS, one of infra/host/files/admins/*.pub; never guessed or
 * retried with another name: fail2ban, KI-132) at `VPS_HOST` from .github/workflows/deploy.yml, host key pinned by
 * infra/host/known_hosts.
 */
import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { heldBy, isDemo, laneFor, parseParallel } from "./parallel";
import { parseQueueLag } from "./queue-lag-lines";
import { redirectPath, tallyFailLines } from "../../tests/load/lib/load-report.js";
import type { StepResult } from "./gate";

// ---------------------------------------------------------------------------------------------------------------
// Arguments

export type GatePart = "all" | "local" | "staging";
export type GateArgs = { part: GatePart; out: string | null };

/** `--part local|staging` (default: both) and `--out <dir under .artifacts/>`. Anything else is refused. */
export function parseGateArgs(argv: readonly string[]): GateArgs {
  const out: GateArgs = { part: "all", out: null };
  const value = (i: number, flag: string): string => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    const [flag, inline] = a.includes("=")
      ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]
      : [a, null];
    if (flag === "--part") {
      const v = inline ?? value(++i, "--part");
      if (v !== "local" && v !== "staging")
        throw new Error(`--part must be local or staging, not "${v}"`);
      out.part = v;
    } else if (flag === "--out") {
      const v = path.normalize(inline ?? value(++i, "--out"));
      if (!/^\.artifacts[/\\][\w.-]/.test(v) || v.split(/[/\\]/).includes(".."))
        throw new Error("--out must be a folder under .artifacts/");
      out.out = v;
    } else {
      throw new Error(
        `unknown argument "${a}" (gate:phase [--part local|staging] [--out .artifacts/<dir>])`,
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Staging only: fixed names, production refused

export const STAGING = Object.freeze({
  environment: "staging",
  project: "moz-staging",
  worker: "moz-staging-worker-1",
});

export const SHA_RE = /^[0-9a-f]{40}$/;

export function assertSha(value: string): string {
  if (!SHA_RE.test(value))
    throw new Error("refused: a commit must be 40 lower-case hex characters");
  return value;
}

/** The gate acts on staging only: anything else (production first of all) is refused before a process starts. */
export function refuseProduction(environment: string): "staging" {
  if (environment !== STAGING.environment)
    throw new Error(`refused: gate:phase acts on staging only, never "${environment}"`);
  return "staging";
}

/** Remote commands, all fixed strings. Nothing else is ever sent over SSH. */
export const REMOTE = Object.freeze({
  integrity: [
    "sudo",
    "docker",
    "exec",
    STAGING.worker,
    "node",
    "cli/integrity-check.mjs",
    "--show",
    "20",
  ],
  queueLag: ["sudo", "docker", "exec", STAGING.worker, "node", "cli/queue-lag.mjs"],
  status: ["sudo", "moz-deploy", "status", STAGING.environment],
} as const);
export type RemoteName = keyof typeof REMOTE;

const BANNED_WORDS = new Set(["env", "printenv", "inspect", "config", "export", "set", "cat"]);

/**
 * Defence in depth over REMOTE: plain words or plain `--flag` words only (sshd hands the command to a shell, so no
 * shell character ever passes), never production, never a word that could dump secrets.
 */
export function assertRemoteSafe(argv: readonly string[]): void {
  for (const a of argv) {
    if (!/^(?:[A-Za-z0-9][A-Za-z0-9./_=-]*|--?[a-z][a-z0-9-]*)$/.test(a))
      throw new Error(`refused remote argument ${JSON.stringify(a)}`);
    if (/production/i.test(a))
      throw new Error("refused: production is never touched by gate:phase");
    if (BANNED_WORDS.has(a.toLowerCase())) throw new Error(`refused remote command word "${a}"`);
  }
  if (!argv.includes(STAGING.worker) && !argv.includes(STAGING.environment))
    throw new Error("refused: a remote command must name the staging stack");
}

/** `VPS_HOST` from the deploy workflow (one IPv4 address). */
export function vpsHost(deployYml: string): string {
  const m = /^\s*VPS_HOST:\s*(\d{1,3}(?:\.\d{1,3}){3})\s*$/m.exec(deployYml);
  if (!m?.[1] || m[1].split(".").some((o) => Number(o) > 255))
    throw new Error("VPS_HOST not found in .github/workflows/deploy.yml");
  return m[1];
}

/** The developer accounts the host is built with (infra/host/files/admins/<user>.pub). */
export function adminUsers(files: readonly string[]): string[] {
  return files
    .filter((f) => f.endsWith(".pub"))
    .map((f) => path.basename(f, ".pub"))
    .filter((u) => /^[a-z][a-z0-9-]{0,31}$/.test(u))
    .sort();
}

/** `<user>@<host>` from VPS_SSH_USER, which must be one of the host's admin users. Never a guess (KI-132). */
export function sshTarget(
  env: Readonly<NodeJS.ProcessEnv>,
  admins: readonly string[],
  host: string,
): string {
  const user = env.VPS_SSH_USER ?? "";
  if (!user)
    throw new Error(
      `needs VPS_SSH_USER (your own VPS user: ${admins.join(" or ")}); never guessed, a wrong name trips fail2ban (KI-132)`,
    );
  if (!admins.includes(user))
    throw new Error(
      `VPS_SSH_USER "${user}" is not a host admin (${admins.join(", ")}); not tried (KI-132)`,
    );
  return `${user}@${host}`;
}

/** The ssh argument array for one allowlisted remote command. */
export function sshArgs(target: string, remote: RemoteName, knownHosts: string): string[] {
  if (!/^[a-z][a-z0-9-]*@\d{1,3}(?:\.\d{1,3}){3}$/.test(target))
    throw new Error("refused ssh target");
  const cmd = REMOTE[remote];
  assertRemoteSafe(cmd);
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${knownHosts}`,
    "-o",
    "ConnectTimeout=20",
    "-o",
    "ServerAliveInterval=30",
    "-T",
    target,
    "--",
    ...cmd,
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Processes: never a shell

export type RunResult = { code: number; stdout: string; stderr: string; seconds: number };
export type Runner = (
  file: string,
  args: readonly string[],
  opts?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<RunResult>;

/** Options every gate child gets: no shell (arguments are passed as an array, never re-parsed). */
export function spawnOptions(
  env: NodeJS.ProcessEnv | undefined,
  timeoutMs: number,
): ExecFileOptionsWithStringEncoding & { shell: false } {
  return {
    shell: false as const,
    windowsHide: true,
    encoding: "utf8" as const,
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: "SIGKILL" as const,
    env: env ?? process.env,
  };
}

export const runFile: Runner = (file, args, opts = {}) => {
  const started = Date.now();
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      spawnOptions(opts.env, opts.timeoutMs ?? 20 * 60_000),
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({
          code,
          stdout,
          stderr: `${stderr}${err && typeof err.code !== "number" ? `\n${err.message}` : ""}`,
          seconds: Math.round((Date.now() - started) / 1000),
        });
      },
    );
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Output scrubbing

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const INTEGRITY_LINES: RegExp[] = [
  /^integrity:check: checked \d+ membership\(s\) in [\d.]+ s: \d+ open issue\(s\), \d+ new, \d+ resolved$/,
  /^integrity:check: open [a-z_]+: \d+$/,
  /^integrity:check: PASS, no open issues$/,
  /^integrity:check: FAIL, \d+ open issue\(s\): triage per RUNBOOK §20$/,
  /^integrity:check: another run holds the lock; nothing checked \(try again shortly\)$/,
];
// The oldest-issue lines end with the issue's details JSON (numbers): only check, entity, ids and time are kept.
const ISSUE_LINE = new RegExp(
  `^integrity:check:\\s+([a-z_]+) ([a-z_]+)/(${UUID}|[0-9]+) shop (${UUID}|-) since (\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z)\\b`,
);

/** Integrity CLI output reduced to counts and ids (F1). Any other line is withheld and counted. */
export function scrubIntegrity(output: string): string[] {
  const kept: string[] = [];
  let withheld = 0;
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const issue = ISSUE_LINE.exec(line);
    if (issue) kept.push(`integrity:check:   ${issue.slice(1, 6).join(" ")}`);
    else if (INTEGRITY_LINES.some((re) => re.test(line))) kept.push(line);
    else withheld += 1;
  }
  if (withheld > 0) kept.push(`[${String(withheld)} other line(s) withheld]`);
  return kept;
}

/** `moz-deploy status staging` → the current and previous release SHAs (null when absent or malformed). */
export function parseDeployStatus(output: string): {
  current: string | null;
  previous: string | null;
} {
  const pick = (label: string): string | null => {
    const line = output.split("\n").find((l) => l.startsWith(`${label}:`));
    const v = line?.slice(label.length + 1).trim() ?? "";
    return SHA_RE.test(v) ? v : null;
  };
  return { current: pick("current"), previous: pick("previous") };
}

const COOKIE_HEADER =
  /\b(set-cookie|cookie|authorization|proxy-authorization)(\s*[:=]\s*)("?)[^\r\n"<]*/gi;
const JSON_COOKIE = /("(?:set-cookie|cookie|authorization)"\s*:\s*")(?:[^"\\]|\\.)*"/gi;

/** Removes cookie and authorization header values and each given secret (≥ 4 chars) from report text. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join("[scrubbed]");
  out = out.replace(JSON_COOKIE, '$1[scrubbed]"');
  return out.replace(COOKIE_HEADER, "$1$2$3[scrubbed]");
}

export const basicAuthValue = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

/** The System page's integrity card → open issues (0 = clean), or null when the card isn't there. */
export function systemIntegrity(html: string): number | null {
  if (!html.includes('data-testid="integrity-card"')) return null;
  const card = html.slice(html.indexOf('data-testid="integrity-card"'));
  if (/No open issues\./.test(card.slice(0, 4000))) return 0;
  const m = /(\d+)(?:<!-- -->)?\s*open\s*(?:<!-- -->)?\s*issues?/.exec(card.slice(0, 4000));
  return m?.[1] ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Freeze (parallel mode)

/** Staging steps run only inside this lane's `pnpm parallel staging freeze` (parallel mode on). */
export function freezeCheck(parallelMd: string | null, gitUser: string): string | null {
  if (!parallelMd) return null;
  const state = parseParallel(parallelMd);
  if (state.mode !== "parallel") return null;
  const me = laneFor(state, gitUser);
  if (!me) return `git user "${gitUser}" matches no lane in progress/PARALLEL.md`;
  if (isDemo(state.staging))
    return `a demo is on (staging: ${state.staging}): staging steps wait until \`pnpm parallel demo end\``;
  if (!/^frozen/i.test(state.staging) || !heldBy(state.staging, me))
    return `staging steps run only inside your freeze: \`pnpm parallel staging freeze "<why>"\` first (staging: ${state.staging})`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// ZAP baseline

// Pinned by digest (ENGINEERING §14); the same image as the weekly run in .github/workflows/scheduled.yml.
export const ZAP_IMAGE =
  "ghcr.io/zaproxy/zaproxy:2.16.1@sha256:7840969c7c9fead565bf9734b12f49f6886db90b1d35b1f74d79710bbd081dab";

/** The env file ZAP reads its basic-auth header from (ZAP's documented auth-header variables), scoped to one host. */
export function zapEnvFile(url: string, auth: { user: string; password: string }): string {
  const host = new URL(url).host;
  return [
    "ZAP_AUTH_HEADER=Authorization",
    `ZAP_AUTH_HEADER_VALUE=${basicAuthValue(auth.user, auth.password)}`,
    `ZAP_AUTH_HEADER_SITE=${host}`,
    "",
  ].join("\n");
}

/** The caller's uid:gid, so ZAP writes the reports as this user into a 0700 folder (security review S2). */
export type RunAs = { uid: number; gid: number };

export function zapArgs(
  reportDir: string,
  envFile: string,
  url: string,
  runAs: RunAs | null = null,
): string[] {
  const target = new URL(url);
  if (target.protocol !== "https:")
    throw new Error("refused: ZAP scans the staging https URL only");
  return [
    "run",
    "--rm",
    ...(runAs ? ["--user", `${String(runAs.uid)}:${String(runAs.gid)}`] : []),
    "--env-file",
    envFile,
    "-v",
    `${path.resolve(reportDir)}:/zap/wrk:rw`,
    ZAP_IMAGE,
    "zap-baseline.py",
    "-t",
    target.origin,
    "-I", // warnings are reported, not failed; a FAIL-level alert exits non-zero (red)
    "-r",
    "zap-report.html",
    "-J",
    "zap-report.json",
    // Running as a uid the image may not know: ZAP's home goes to the container's /tmp (gone with --rm).
    "-z",
    "-dir /tmp/zap-home",
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Rollback rehearsal (deploy.yml, environment=staging only)

export function deployDispatchArgs(sha: string): string[] {
  return [
    "workflow",
    "run",
    "deploy.yml",
    "--ref",
    "main",
    "-f",
    `environment=${refuseProduction(STAGING.environment)}`,
    "-f",
    "action=deploy",
    "-f",
    `sha=${assertSha(sha)}`,
  ];
}

/** The login `gh api user --jq .login` printed, or null for anything that isn't a GitHub login. */
export function ghLogin(stdout: string): string | null {
  const login = stdout.trim();
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login) ? login : null;
}

/**
 * deploy.yml's dispatched runs of main, only this user's when the login is known (security review S3: another
 * person's dispatch in the same minute is never taken for ours).
 */
export function deployRunsArgs(login: string | null): string[] {
  return [
    "run",
    "list",
    "--workflow",
    "deploy.yml",
    "--event",
    "workflow_dispatch",
    "--branch",
    "main",
    ...(login ? ["--user", login] : []),
    "--limit",
    "10",
    "--json",
    "databaseId,createdAt,status,conclusion,headBranch,displayTitle,event",
  ];
}

type RunRow = {
  databaseId: number;
  createdAt: string;
  status: string;
  conclusion: string | null;
  headBranch?: unknown;
  displayTitle?: unknown;
  event?: unknown;
};

/**
 * Ours: a workflow_dispatch of main (`deployDispatchArgs`), titled "Deploy" (deploy.yml has no run-name) or a title
 * that names staging, never one naming production.
 */
const isOurDispatch = (r: RunRow): boolean =>
  r.headBranch === "main" &&
  r.event === "workflow_dispatch" &&
  typeof r.displayTitle === "string" &&
  /^Deploy\b/.test(r.displayTitle) &&
  !/prod/i.test(r.displayTitle);

/** The run this gate dispatched: the oldest of ours created at or after `sinceMs` (15 s clock slack). */
export function pickDispatchedRun(json: string, sinceMs: number): number | null {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  const mine = (rows as RunRow[])
    .filter(
      (r) =>
        Number.isInteger(r.databaseId) &&
        Date.parse(r.createdAt) >= sinceMs - 15_000 &&
        isOurDispatch(r),
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return mine[0]?.databaseId ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Steps

export type StagingDeps = {
  run: Runner;
  env: Readonly<NodeJS.ProcessEnv>;
  outDir: string;
  /** `<user>@<host>`, or throws with the reason (no VPS_SSH_USER, not an admin). */
  target: () => string;
  knownHosts: string;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

const result = (
  name: string,
  status: StepResult["status"],
  seconds: number,
  note?: string,
): StepResult => ({
  name,
  status,
  seconds,
  ...(note ? { note: note.slice(0, 200) } : {}),
});

function basicAuth(env: Readonly<NodeJS.ProcessEnv>): { user: string; password: string } | null {
  const user = env.STAGING_BASIC_AUTH_USER ?? "";
  const password = env.STAGING_BASIC_AUTH_PASSWORD ?? "";
  return user && password ? { user, password } : null;
}

const secretsOf = (env: Readonly<NodeJS.ProcessEnv>): string[] => {
  const a = basicAuth(env);
  return a ? [a.password, basicAuthValue(a.user, a.password).slice("Basic ".length)] : [];
};

/** The one staging host the gate may reach: `APP_HOST` in infra/deploy/staging.env (never production, never an apex). */
export function pinnedStagingHost(stagingEnv: string): string {
  const host = /^APP_HOST=([a-z0-9.-]+)\s*$/m.exec(stagingEnv)?.[1]?.toLowerCase() ?? "";
  if (!host) throw new Error("APP_HOST not found in infra/deploy/staging.env");
  // By name, not by shape: production is a subdomain too (app.mozrewards.com).
  if (!/^staging\.[^.]+\./.test(host))
    throw new Error(`refused: pinned staging host "${host}" is not a staging subdomain`);
  return host;
}

/**
 * STAGING_URL must be https on the pinned staging host, default port, no credentials (security review S1, 7 Dec):
 * a production URL, plain http or a look-alike host is refused before any step runs.
 */
export function assertStagingUrl(raw: string, pinnedHost: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("refused: STAGING_URL is not a URL");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") throw new Error("refused: STAGING_URL must be https");
  if (/production/.test(host))
    throw new Error("refused: production is never touched by gate:phase");
  if (host.split(".").length < 3) throw new Error("refused: STAGING_URL must not be the bare apex");
  if (url.username || url.password || url.port)
    throw new Error("refused: STAGING_URL must not carry credentials or a port");
  if (host !== pinnedHost)
    throw new Error(`refused: STAGING_URL host must be ${pinnedHost} (infra/deploy/staging.env)`);
}

const readPinnedStagingHost = (): string =>
  pinnedStagingHost(readFileSync(path.join("infra", "deploy", "staging.env"), "utf8"));

/** Which staging inputs are missing or refused (null = all there and the URL is the pinned staging host). */
export function stagingMissing(
  env: Readonly<NodeJS.ProcessEnv>,
  pinnedHost: () => string = readPinnedStagingHost,
): string | null {
  if (!env.STAGING_URL) return "needs STAGING_URL";
  try {
    assertStagingUrl(env.STAGING_URL, pinnedHost());
  } catch (err) {
    return (err as Error).message;
  }
  if (!basicAuth(env)) return "needs STAGING_BASIC_AUTH_USER and STAGING_BASIC_AUTH_PASSWORD";
  return null;
}

async function ssh(
  deps: StagingDeps,
  remote: RemoteName,
  timeoutMs = 5 * 60_000,
): Promise<RunResult> {
  return deps.run("ssh", sshArgs(deps.target(), remote, deps.knownHosts), { timeoutMs });
}

function writeOut(deps: StagingDeps, file: string, text: string): void {
  writeFileSync(path.join(deps.outDir, file), scrubSecrets(text, secretsOf(deps.env)));
}

/** ZAP baseline against staging: a FAIL-level alert (or any error) is red; the report goes to `<out>/zap/`. */
export async function zapStep(deps: StagingDeps): Promise<StepResult> {
  const name = "ZAP baseline (staging)";
  const started = deps.now();
  const auth = basicAuth(deps.env);
  const url = deps.env.STAGING_URL ?? "";
  const missing = stagingMissing(deps.env);
  if (missing || !auth || !url) return result(name, "not-verified", 0, missing ?? "");
  const reportDir = path.join(deps.outDir, "zap");
  rmSync(reportDir, { recursive: true, force: true });
  writeFileSync(path.join(deps.outDir, ".keep"), "");
  const secretDir = mkdtempSync(path.join(tmpdir(), "moz-zap-"));
  const envFile = path.join(secretDir, "zap.env");
  try {
    writeFileSync(envFile, zapEnvFile(url, auth), { mode: 0o600 });
    // ZAP runs as this user (`--user uid:gid`) and writes the reports into the mounted folder, which stays 0700
    // (security review S2: never opened to everyone for the run).
    const { mkdirSync } = await import("node:fs");
    mkdirSync(reportDir, { recursive: true, mode: 0o700 });
    chmodSync(reportDir, 0o700);
    const runAs =
      process.getuid && process.getgid ? { uid: process.getuid(), gid: process.getgid() } : null;
    const r = await deps.run("docker", zapArgs(reportDir, envFile, url, runAs), {
      timeoutMs: 30 * 60_000,
    });
    for (const f of readdirSync(reportDir)) {
      const file = path.join(reportDir, f);
      if (/\.(html|json|md|xml|ya?ml|txt|log)$/i.test(f))
        writeFileSync(file, scrubSecrets(readFileSync(file, "utf8"), secretsOf(deps.env)));
    }
    writeOut(deps, "zap.log", `${r.stdout}\n${r.stderr}`);
    const fails = /FAIL-NEW:\s*(\d+)/.exec(r.stdout)?.[1];
    return r.code === 0
      ? result(name, "pass", Math.round((deps.now() - started) / 1000), `report ${reportDir}`)
      : result(
          name,
          "fail",
          Math.round((deps.now() - started) / 1000),
          `${fails ? `${fails} FAIL-level alert(s)` : `exit ${String(r.code)}`}: see ${reportDir}`,
        );
  } finally {
    rmSync(secretDir, { recursive: true, force: true });
  }
}

/** Reconciliation clean: `integrity-check` in the running staging worker (counts and ids only) + the System page. */
export async function reconciliationStep(deps: StagingDeps): Promise<StepResult> {
  const name = "reconciliation clean";
  const started = deps.now();
  const secs = (): number => Math.round((deps.now() - started) / 1000);
  let r: RunResult;
  try {
    r = await ssh(deps, "integrity", 20 * 60_000);
  } catch (err) {
    return result(name, "not-verified", 0, (err as Error).message);
  }
  const lines = scrubIntegrity(`${r.stdout}\n${r.stderr}`);
  writeOut(deps, "reconciliation.log", `${lines.join("\n")}\n`);
  if (r.code === 3)
    return result(name, "fail", secs(), "another integrity run held the lock: run the step again");
  if (r.code === 255)
    return result(name, "fail", secs(), "ssh failed (no retry with another user: KI-132)");
  if (r.code !== 0)
    return result(
      name,
      "fail",
      secs(),
      lines.find((l) => l.includes("FAIL")) ?? `exit ${String(r.code)}`,
    );

  const page = await systemPageRead(deps);
  writeOut(deps, "reconciliation.log", `${lines.join("\n")}\nSystem page: ${page.note}\n`);
  if (page.open === null)
    return result(name, "not-verified", secs(), `CLI clean; System page ${page.note}`);
  return page.open === 0
    ? result(name, "pass", secs(), "CLI and System page: no open issues")
    : result(name, "fail", secs(), `System page shows ${String(page.open)} open issue(s)`);
}

/** What a redirect from an admin page means (src/server/portal/decide.ts), by its target path. */
const ADMIN_REDIRECTS: Readonly<Record<string, string>> = {
  "/staff/sign-in":
    "no valid admin session: signed out, expired, or past the 2 h admin session limit; sign in again",
  "/staff/security": "signed in without two-step verification; finish the TOTP step",
};

/** `not read: HTTP 3xx → <path> (<meaning>)`: the Location's path only, never its query or the cookie (P2-16 K). */
export function redirectNote(status: number, location: string | null, baseUrl: string): string {
  const to = redirectPath(location, baseUrl);
  const meaning = ADMIN_REDIRECTS[to];
  return `not read: HTTP ${String(status)} → ${to}${meaning ? ` (${meaning})` : ""}`;
}

/** `/admin/system` as a signed-in admin owner (ADMIN_COOKIE_FILE, operator-made); only the issue count is kept. */
async function systemPageRead(deps: StagingDeps): Promise<{ open: number | null; note: string }> {
  const file = deps.env.ADMIN_COOKIE_FILE;
  const auth = basicAuth(deps.env);
  if (!file || !auth)
    return { open: null, note: "not read: needs ADMIN_COOKIE_FILE (a signed-in admin owner)" };
  const cookie = readFileSync(file, "utf8").trim();
  try {
    const res = await deps.fetch(new URL("/admin/system", deps.env.STAGING_URL).href, {
      headers: { Authorization: basicAuthValue(auth.user, auth.password), Cookie: cookie },
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400)
      return {
        open: null,
        note: redirectNote(res.status, res.headers.get("location"), deps.env.STAGING_URL ?? ""),
      };
    if (res.status !== 200) return { open: null, note: `not read: HTTP ${String(res.status)}` };
    const open = systemIntegrity(await res.text());
    return open === null
      ? { open: null, note: "not read: no integrity card" }
      : { open, note: `${String(open)} open issue(s)` };
  } catch {
    return { open: null, note: "not read: request failed" };
  }
}

/** GET `/api/health/ready` and `/` through basic auth: both 200. */
export async function stagingSmoke(deps: StagingDeps): Promise<string | null> {
  const auth = basicAuth(deps.env);
  const base = deps.env.STAGING_URL ?? "";
  const missing = stagingMissing(deps.env);
  if (missing || !auth || !base) return missing ?? "needs STAGING_URL and basic auth";
  for (const p of ["/api/health/ready", "/"]) {
    try {
      const res = await deps.fetch(new URL(p, base).href, {
        headers: { Authorization: basicAuthValue(auth.user, auth.password) },
        redirect: "manual",
      });
      if (res.status !== 200) return `${p} answered ${String(res.status)}`;
    } catch {
      return `${p} request failed`;
    }
  }
  return null;
}

async function releases(
  deps: StagingDeps,
): Promise<{ current: string | null; previous: string | null }> {
  const r = await ssh(deps, "status");
  if (r.code !== 0)
    throw new Error(
      `moz-deploy status failed (exit ${String(r.code)}; no retry with another user: KI-132)`,
    );
  return parseDeployStatus(r.stdout);
}

/** Dispatches deploy.yml (staging) for `sha`, waits for its run, checks the host's current release and smokes it. */
async function deployLeg(
  deps: StagingDeps,
  sha: string,
): Promise<{ seconds: number; error: string | null }> {
  const started = deps.now();
  const secs = (): number => Math.round((deps.now() - started) / 1000);
  const d = await deps.run("gh", deployDispatchArgs(sha), { timeoutMs: 60_000 });
  if (d.code !== 0)
    return { seconds: secs(), error: `gh workflow run failed (exit ${String(d.code)})` };
  // Who dispatched it (S3): the run list then holds only this user's runs. Unknown → main's dispatches only.
  const me = await deps.run("gh", ["api", "user", "--jq", ".login"], { timeoutMs: 60_000 });
  const login = me.code === 0 ? ghLogin(me.stdout) : null;
  let id: number | null = null;
  for (let i = 0; i < 12 && id === null; i++) {
    await deps.sleep(10_000);
    const l = await deps.run("gh", deployRunsArgs(login), { timeoutMs: 60_000 });
    if (l.code === 0) id = pickDispatchedRun(l.stdout, started);
  }
  if (id === null) return { seconds: secs(), error: "the dispatched deploy run did not appear" };
  const deadline = started + 45 * 60_000;
  let conclusion = "";
  while (deps.now() < deadline) {
    await deps.sleep(20_000);
    const v = await deps.run("gh", ["run", "view", String(id), "--json", "status,conclusion"], {
      timeoutMs: 60_000,
    });
    if (v.code !== 0) continue;
    const s = JSON.parse(v.stdout) as { status: string; conclusion: string | null };
    if (s.status === "completed") {
      conclusion = s.conclusion ?? "";
      break;
    }
  }
  if (conclusion === "skipped")
    return {
      seconds: secs(),
      error: `deploy run ${String(id)} skipped: staging deploys are paused (STAGING_DEPLOY_PAUSED, a demo is on); after \`pnpm parallel demo end\` run this step again`,
    };
  if (conclusion !== "success") {
    // Say whether traffic moved: moz-deploy stops before rolling web on a failed seed or migration (P2-16 K).
    const at = await releases(deps).catch(() => null);
    const where =
      at === null
        ? "staging's release unknown (moz-deploy status failed)"
        : at.current === sha
          ? `staging runs ${sha}: the deploy failed after switching traffic`
          : `staging still runs ${at.current ?? "?"}: the deploy failed before switching traffic`;
    return {
      seconds: secs(),
      error: `deploy run ${String(id)} ${conclusion || "did not finish in 45 min"}; ${where}`,
    };
  }
  const now = await releases(deps);
  if (now.current !== sha)
    return { seconds: secs(), error: `staging runs ${now.current ?? "?"}, expected ${sha}` };
  const smoke = await stagingSmoke(deps);
  return { seconds: secs(), error: smoke ? `smoke after deploy: ${smoke}` : null };
}

/** Rollback rehearsal: deploy N-1 (the host's previous release), smoke, redeploy N, smoke; seconds recorded. */
export async function rollbackStep(deps: StagingDeps): Promise<StepResult> {
  const name = "rollback rehearsal (staging)";
  const started = deps.now();
  const secs = (): number => Math.round((deps.now() - started) / 1000);
  let rel: { current: string | null; previous: string | null };
  try {
    rel = await releases(deps);
  } catch (err) {
    return result(name, "not-verified", 0, (err as Error).message);
  }
  const { current: n, previous: prev } = rel;
  if (!n || !prev || n === prev)
    return result(name, "not-verified", secs(), "staging has no distinct previous release");
  const back = await deployLeg(deps, prev);
  // Always put N back, even when the N-1 leg failed half-way.
  const forward = await deployLeg(deps, n);
  const record = {
    at: new Date(started).toISOString(),
    n,
    nMinus1: prev,
    toNMinus1Seconds: back.seconds,
    backToNSeconds: forward.seconds,
    errors: [back.error, forward.error].filter(Boolean),
  };
  writeOut(deps, "rollback.json", `${JSON.stringify(record, null, 2)}\n`);
  const note = `N-1 ${prev.slice(0, 7)} in ${String(back.seconds)} s, N ${n.slice(0, 7)} in ${String(forward.seconds)} s`;
  if (back.error || forward.error)
    return result(name, "fail", secs(), `${back.error ?? forward.error ?? ""} (${note})`);
  return result(name, "pass", secs(), `${note}, smoke passed`);
}

/** The smoke's proven-flow lines (tests/load/lib/load-report.js `smokeSummaryLines`): each flow's `ok` count, or null. */
function smokeFlowLines(output: string): { noun: string; line: string; ok: number | null }[] {
  const flows = [
    { noun: "claim", name: "claims", re: /k6-claims: ok (\d+) refused \d+ failed \d+/ },
    { noun: "reveal", name: "reveals", re: /k6-reveals: ok (\d+) refused \d+ failed \d+/ },
    { noun: "game", name: "games", re: /k6-games: ok (\d+) refused \d+ failed \d+/ },
  ];
  return flows.map(({ noun, name, re }) => {
    const m = re.exec(output);
    return { noun, line: m?.[0] ?? `k6-${name}: missing`, ok: m ? Number(m[1]) : null };
  });
}

/** k6 smoke against staging with the queue lag sampled over SSH every minute (and once at the end). */
export async function k6Step(
  deps: StagingDeps,
  k6: { file: string; args: readonly string[] },
  opts: { vus: string; duration: string; sampleMs: number; maxLagSec: number },
): Promise<StepResult> {
  const name = "k6 smoke (staging)";
  const started = deps.now();
  const secs = (): number => Math.round((deps.now() - started) / 1000);
  const missing = stagingMissing(deps.env);
  if (missing) return result(name, "not-verified", 0, missing);
  try {
    deps.target();
  } catch (err) {
    return result(name, "not-verified", 0, `queue lag unreadable: ${(err as Error).message}`);
  }
  const lags: (number | null)[] = [];
  const sample = async (): Promise<void> => {
    const r = await ssh(deps, "queueLag", 60_000).catch(() => null);
    // The CLI prints with console.warn, so its lines come back on stderr (both read; P2-16 step I).
    lags.push(r && r.code === 0 ? parseQueueLag(`${r.stdout}\n${r.stderr}`) : null);
  };
  // An object, not a `let`: the loop reads a flag the code after it flips (no narrowing to `true`).
  const sampling = { running: true };
  const sampler = (async () => {
    while (sampling.running) {
      await sample();
      await deps.sleep(opts.sampleMs);
    }
  })();
  const env: NodeJS.ProcessEnv = {
    ...deps.env,
    BASE_URL: deps.env.STAGING_URL,
    VUS: opts.vus,
    DURATION: opts.duration,
  };
  const r = await deps.run(k6.file, k6.args, { env, timeoutMs: 30 * 60_000 });
  sampling.running = false;
  await sampler;
  await sample();
  const output = `${r.stdout}\n${r.stderr}`;
  // Every failed check printed one `k6-fail` line (tests/load/lib/load-report.js): tallied here, 20 kept per flow.
  const fails = tallyFailLines(output);
  const failCount = fails.tally.reduce((n, l) => n + Number(l.split(" ")[0]), 0);
  const tally =
    fails.tally.length === 0
      ? "failures by flow and status: none"
      : `failures by flow and status (${String(failCount)}):\n${fails.tally.map((l) => `  ${l}`).join("\n")}${
          fails.cappedVus > 0
            ? `\n  (${String(fails.cappedVus)} VU(s) hit their line cap: counts are a lower bound)`
            : ""
        }`;
  // P3-14 step K: the smoke's claim counts (`k6-claims: ok N refused N failed N`) are evidence (review LOW 3); since
  // P4-10 step F so are the Market reveals and the scored games (`k6-reveals:`, `k6-games:`).
  const flowLines = smokeFlowLines(output);
  const claims = flowLines.map((f) => f.line.replace(/^k6-([a-z]+): /, "$1 ")).join("; ");
  writeOut(
    deps,
    "k6-smoke.log",
    `${fails.kept}\n${tally}\n${flowLines.map((f) => f.line).join("\n")}\nqueue lag samples (s): ${lags.map((l) => (l === null ? "?" : String(l))).join(", ")}\n`,
  );
  const top = fails.tally.slice(0, 3).join("; ");
  const read = lags.filter((l): l is number => l !== null);
  const worst = read.length > 0 ? Math.max(...read) : null;
  const skipped = /k6-flows-skipped: ([a-z,-]+)/.exec(output)?.[1] ?? "unknown";
  if (r.code !== 0)
    return result(
      name,
      "fail",
      secs(),
      `k6 thresholds or run failed (exit ${String(r.code)}); queue lag max ${String(worst ?? "?")} s${top ? `; top failures: ${top}` : ""}`,
    );
  if (worst === null) return result(name, "fail", secs(), "queue lag never read");
  if (worst >= opts.maxLagSec)
    return result(
      name,
      "fail",
      secs(),
      `queue lag ${String(worst)} s ≥ ${String(opts.maxLagSec)} s`,
    );
  if (skipped !== "none")
    return result(
      name,
      "not-verified",
      secs(),
      `thresholds met, queue lag max ${String(worst)} s; flows not run: ${skipped}`,
    );
  // P3-14 step K: a claim flow that met only refusals proves nothing about claims (security design check, finding 6);
  // the same for reveals and games (P4-10 step F).
  const unproven = flowLines.filter((f) => f.ok === null || f.ok === 0).map((f) => f.noun);
  if (unproven.length > 0)
    return result(
      name,
      "not-verified",
      secs(),
      `thresholds met, queue lag max ${String(worst)} s; no successful ${unproven.join(", no successful ")} (${claims})`,
    );
  return result(
    name,
    "pass",
    secs(),
    `thresholds met, queue lag max ${String(worst)} s; ${claims}`,
  );
}
