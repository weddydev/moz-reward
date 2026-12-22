/**
 * `pnpm ci:usage [--enforce]` — GitHub Actions usage this month vs the free allowance (P0-14, ENGINEERING §16,
 * ARCHITECTURE §10). Used by /subphase-complete.
 *   Source 1 (exact): the owner's billing usage report — needs the `user` token scope
 *            (`gh auth refresh -h github.com -s user`, HUMAN_TASKS H-30).
 *   Source 2 (estimate): this repo's jobs this month, each rounded up to a whole minute as GitHub bills them.
 * ≥ 70% → warning (free-tier rule). ≥ 80% → scheduled workflows must pause: `--enforce` disables them
 * (`gh workflow disable`); push CI keeps running. Re-enable next month with `gh workflow enable <file>`.
 * A public repository never pauses: GitHub doesn't bill standard runners there (DECISIONS 14 Nov; the minutes
 * only with `--minutes`, KI-79). Going private before launch (CARRIED C-43) brings the budget back automatically.
 * The estimate is time-boxed (P5-13, C-43): it stops after `CI_USAGE_TIME_BOX_MS` (default 6 min, so the scheduled
 * `budget` job stays inside its 10 min limit on a busy private repo) and an unfinished count raises the state to at
 * least "warn" (a partial count is a lower bound: fail towards telling us, never towards spending).
 * Env: ACTIONS_MONTHLY_MINUTES (default 2000, GitHub Free), CI_USAGE_TIME_BOX_MS.
 */
import { execFile, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { isDirectRun } from "../src/lib/is-direct-run";

export const SCHEDULED_WORKFLOWS = ["scheduled.yml"];
export const WARN_AT = 0.7;
export const PAUSE_AT = 0.8;
export const DEFAULT_TIME_BOX_MS = 6 * 60_000;
/** The scheduled budget job has 10 min in all; checkout and install take ~1–2, so the box never exceeds 8. */
export const MAX_TIME_BOX_MS = 8 * 60_000;

export type BillingItem = { product?: string; unitType?: string; quantity?: number };
export type Job = { started_at: string | null; completed_at: string | null };

/** Actions minutes from the billing usage report items. */
export function minutesFromBilling(items: BillingItem[]): number {
  return items
    .filter(
      (i) => i.product?.toLowerCase() === "actions" && i.unitType?.toLowerCase() === "minutes",
    )
    .reduce((sum, i) => sum + (i.quantity ?? 0), 0);
}

/** Billed minutes estimate: each finished job rounded up to a whole minute. */
export function minutesFromJobs(jobs: Job[]): number {
  return jobs.reduce((sum, j) => {
    if (!j.started_at || !j.completed_at) return sum;
    const ms = Date.parse(j.completed_at) - Date.parse(j.started_at);
    return sum + (ms > 0 ? Math.ceil(ms / 60_000) : 0);
  }, 0);
}

export type Visibility = "public" | "private" | "internal";

/** Runs `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** The estimate's time box from the environment; anything unusable or past `MAX_TIME_BOX_MS` → the default. */
export function timeBoxMs(env: Record<string, string | undefined>): number {
  const n = Number(env.CI_USAGE_TIME_BOX_MS);
  return env.CI_USAGE_TIME_BOX_MS && Number.isFinite(n) && n > 0 && n <= MAX_TIME_BOX_MS
    ? n
    : DEFAULT_TIME_BOX_MS;
}

/**
 * Like `mapLimit`, but time-boxed: after `ms` no new item starts, in-flight calls get the abort signal, and it
 * returns at once with the results that finished inside the box (in finishing order), even if a call ignores the
 * signal. `complete` is true only when every item finished.
 */
export async function mapLimitWithin<T, R>(
  items: readonly T[],
  limit: number,
  ms: number,
  fn: (item: T, signal: AbortSignal) => Promise<R>,
): Promise<{ results: R[]; total: number; complete: boolean }> {
  const ac = new AbortController();
  // A function, so the check after `await` reads the signal again (it may have aborted meanwhile).
  const stopped = (): boolean => ac.signal.aborted;
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!stopped() && next < items.length) {
      const i = next++;
      const r = await fn(items[i] as T, ac.signal);
      if (!stopped()) results.push(r);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const box = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.race([Promise.all(workers), box]);
  clearTimeout(timer);
  ac.abort();
  const counted = results.slice();
  return { results: counted, total: items.length, complete: counted.length === items.length };
}

export function level(
  used: number,
  allowance: number,
  visibility: Visibility = "private",
): "ok" | "warn" | "pause" {
  if (visibility === "public") return "ok";
  const share = used / allowance;
  return share >= PAUSE_AT ? "pause" : share >= WARN_AT ? "warn" : "ok";
}

/** `level`, but an unfinished (time-boxed) estimate is at least "warn": its count is only a lower bound. */
export function boundedLevel(
  used: number,
  allowance: number,
  visibility: Visibility,
  complete: boolean,
): "ok" | "warn" | "pause" {
  const l = level(used, allowance, visibility);
  return complete || l !== "ok" || visibility === "public" ? l : "warn";
}

/**
 * The estimate lists every job of every run this month (minutes once the month is busy, KI-79): a public repository
 * never pauses, so it is skipped there unless `--minutes` asks for the figure. It ran the scheduled budget job past
 * its 10 min limit on 9 Dec (48251427305, P2-16 T).
 */
export function needsMinutes(visibility: Visibility, argv: readonly string[]): boolean {
  return visibility !== "public" || argv.includes("--minutes");
}

function gh(args: string[], timeoutMs?: number): { ok: boolean; out: string; timedOut: boolean } {
  const r = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    ok: r.status === 0,
    out: r.status === 0 ? r.stdout : `${r.stdout}${r.stderr}`,
    timedOut,
  };
}

function ghAsync(args: string[], signal: AbortSignal): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(
      "gh",
      args,
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, signal },
      (err, stdout) => {
        resolve({ ok: !err, out: stdout });
      },
    );
  });
}

function repo(): { owner: string; name: string; visibility: Visibility } {
  const r = gh([
    "repo",
    "view",
    "--json",
    "owner,name,visibility",
    "--jq",
    '.owner.login + "/" + .name + "/" + (.visibility | ascii_downcase)',
  ]);
  const [owner, name, vis] = r.out.trim().split("/");
  if (!r.ok || !owner || !name || !vis)
    throw new Error(`can't read the GitHub repository: ${r.out.trim()}`);
  // Anything unexpected counts as billed (fail towards pausing, never towards spending).
  const visibility: Visibility = vis === "public" || vis === "internal" ? vis : "private";
  return { owner, name, visibility };
}

function exactMinutes(owner: string, now: Date): number | null {
  const r = gh([
    "api",
    `users/${owner}/settings/billing/usage?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`,
  ]);
  if (!r.ok) return null;
  const body = JSON.parse(r.out) as { usageItems?: BillingItem[] };
  return minutesFromBilling(body.usageItems ?? []);
}

/** `total` is null when the run list itself didn't finish inside the box. */
type Estimate = { minutes: number; counted: number; total: number | null; complete: boolean };

/**
 * One `gh api` call per run; ~500 runs a month took ~6 min one at a time (KI-79), so 16 at once, and the whole
 * estimate (run list included) inside `boxMs` (P5-13).
 */
async function estimatedMinutes(
  owner: string,
  name: string,
  now: Date,
  boxMs: number,
): Promise<Estimate> {
  const started = Date.now();
  const since = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const runs = gh(
    [
      "api",
      "--paginate",
      `repos/${owner}/${name}/actions/runs?created=>=${since}&per_page=100`,
      "--jq",
      ".workflow_runs[].id",
    ],
    boxMs,
  );
  if (runs.timedOut) return { minutes: 0, counted: 0, total: null, complete: false };
  if (!runs.ok) throw new Error(`can't list workflow runs: ${runs.out.trim()}`);
  const ids = runs.out.split("\n").filter(Boolean);
  const remaining = Math.max(0, boxMs - (Date.now() - started));
  const perRun = await mapLimitWithin(ids, 16, remaining, async (id, signal) => {
    const r = await ghAsync(
      [
        "api",
        "--paginate",
        `repos/${owner}/${name}/actions/runs/${id}/jobs?per_page=100`,
        "--jq",
        ".jobs[]",
      ],
      signal,
    );
    if (!r.ok) return [];
    return r.out
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Job);
  });
  return {
    minutes: minutesFromJobs(perRun.results.flat()),
    counted: perRun.results.length,
    total: perRun.total,
    complete: perRun.complete,
  };
}

async function main(): Promise<void> {
  const enforce = process.argv.includes("--enforce");
  const allowance = Number(process.env.ACTIONS_MONTHLY_MINUTES ?? 2000);
  const now = new Date();
  const { owner, name, visibility } = repo();
  if (!needsMinutes(visibility, process.argv)) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "state=ok\n");
    console.warn(
      "[ci:usage] public repository: standard runners are unbilled, so nothing pauses (minutes: pnpm ci:usage --minutes)",
    );
    process.exit(0);
  }
  const exact = exactMinutes(owner, now);
  const boxMs = timeBoxMs(process.env);
  const estimate = exact === null ? await estimatedMinutes(owner, name, now, boxMs) : null;
  const used = exact ?? estimate?.minutes ?? 0;
  const complete = estimate?.complete ?? true;
  const source =
    exact !== null
      ? "billing report (exact, all of the owner's repos)"
      : complete
        ? "estimate from this repo's job durations (exact needs: gh auth refresh -h github.com -s user)"
        : `partial estimate, at least this many: ${estimate?.counted ?? 0} of ${estimate?.total ?? "?"} runs inside the ${Math.round(boxMs / 1000)} s time box (exact needs: gh auth refresh -h github.com -s user)`;
  const share = Math.round((used / allowance) * 100);
  const state = boundedLevel(used, allowance, visibility, complete);
  // In GitHub Actions, scheduled.yml reads `state` to skip its suites at ≥ 80%.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\n`);
  console.warn(
    `[ci:usage] ${now.toISOString().slice(0, 7)}: ${used} of ${allowance} Actions minutes (${share}%) — ${source}`,
  );
  if (visibility === "public")
    console.warn("[ci:usage] public repository: standard runners are unbilled, so nothing pauses");
  if (state === "warn")
    console.warn(
      level(used, allowance, visibility) === "warn"
        ? `[ci:usage] WARN: past ${WARN_AT * 100}% of the free allowance`
        : "[ci:usage] WARN: the estimate didn't finish inside its time box, so the state is raised to warn",
    );
  if (state === "pause") {
    console.warn(
      `[ci:usage] ≥ ${PAUSE_AT * 100}%: scheduled workflows must pause (push CI continues)`,
    );
    if (enforce) {
      for (const wf of SCHEDULED_WORKFLOWS) {
        const r = gh(["workflow", "disable", wf]);
        console.warn(`[ci:usage] ${r.ok ? "disabled" : "could not disable"} ${wf}`);
      }
    } else {
      console.warn("[ci:usage] run `pnpm ci:usage --enforce` to disable them, and tell the human");
    }
  }
  process.exit(state === "pause" && !enforce ? 2 : 0);
}

if (isDirectRun(import.meta.url)) void main();
