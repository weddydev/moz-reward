/**
 * `pnpm parallel demo start <why…> | demo end` — the demo freeze (PX-03, docs/plans/p4-parallel.md §4; human,
 * 10 Dec 2026: "make sure nobody is working while I give a demo").
 *
 * A staging freeze alone is only a flag between the lanes; staging still deploys after every green CI on main. The
 * demo freeze makes it a hard stop: the repo variable STAGING_DEPLOY_PAUSED=true makes deploy.yml's `resolve` job
 * skip every staging deploy (automatic or dispatched; production and a staging rollback still run), PARALLEL.md's
 * Staging line says DEMO (status blocks landing for both lanes, gate-staging refuses), and a SIGNALS row tells the
 * other lane to stop. `demo end` reverses it and, when main moved during the demo, dispatches one staging deploy of
 * the newest green main.
 *
 * Everything outside (gh, origin/main's files, the commit, the clock, the health URLs) comes in through DemoDeps,
 * so the behaviour is unit-tested (scripts/demo.test.ts).
 */
import { deployDispatchArgs } from "./gate-staging";
import { heldBy, isDemo, laneFor, type Lane, parseParallel, setKey } from "./parallel";

export const DEMO_VAR = "STAGING_DEPLOY_PAUSED";

export type DemoFiles = { parallel: string; signals: string };
export type GhResult = { code: number; out: string; err: string };
export type DemoDeps = {
  user: string; // git user.name
  gh: (args: readonly string[]) => GhResult;
  read: () => DemoFiles; // origin/main, freshly fetched
  /** One commit of both files on top of origin/main (re-run on a race); unchanged files = nothing committed. */
  commit: (edit: (cur: DemoFiles) => DemoFiles & { message: string }) => void;
  now: () => string; // "YYYY-MM-DD HH:MM", local clock
  health: (path: string) => Promise<number | null>; // HTTP status of a public staging health URL, null = no answer
  say: (line: string) => void;
};

// --- pure helpers -----------------------------------------------------------------------------------------------

export function demoStagingValue(o: {
  developer: string;
  since: string;
  greenSha: string | null;
  why: string;
}): string {
  const at = o.greenSha ? o.greenSha.slice(0, 12) : "unknown";
  return `frozen by ${o.developer} since ${o.since} — DEMO (green main ${at}): ${o.why}`;
}

/** The green main SHA (12 chars) a demo started on; null when the value has none. */
export function demoGreenSha(staging: string): string | null {
  return /— DEMO \(green main ([0-9a-f]{7,40})\)/.exec(staging)?.[1] ?? null;
}

/** A row at the top of SIGNALS.md's "## Signals …" table (newest first). */
export function prependSignal(signals: string, cells: readonly string[]): string {
  const lines = signals.split("\n");
  const start = lines.findIndex((l) => l.startsWith("## Signals"));
  const sep = lines.findIndex((l, i) => i > start && /^\|(?:\s*-+\s*\|)+\s*$/.test(l));
  if (start < 0 || sep < 0) throw new Error('SIGNALS.md has no "## Signals" table');
  lines.splice(sep + 1, 0, `| ${cells.join(" | ")} |`);
  return lines.join("\n");
}

type Run = {
  databaseId?: unknown;
  status?: unknown;
  conclusion?: unknown;
  headSha?: unknown;
};

const runs = (json: string): Run[] | null => {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as Run[]) : null;
  } catch {
    return null;
  }
};

/** The first Deploy run not completed (queued, waiting, in progress); id 0 = the list was unreadable. */
export function activeRun(json: string): { id: number; status: string } | null {
  const list = runs(json);
  if (!list) return { id: 0, status: "unreadable" };
  const r = list.find((x) => x.status !== "completed");
  return r ? { id: Number(r.databaseId), status: String(r.status) } : null;
}

/** From main's push CI runs (newest first): the newest green SHA and a run still going. */
export function greenMain(json: string): { green: string | null; running: number | null } {
  const list = runs(json) ?? [];
  const green = list.find((r) => r.status === "completed" && r.conclusion === "success");
  const running = list.find((r) => r.status !== "completed");
  return {
    green: typeof green?.headSha === "string" ? green.headSha : null,
    running: running ? Number(running.databaseId) : null,
  };
}

// --- gh calls ---------------------------------------------------------------------------------------------------

const setPause = (on: boolean): string[] => ["variable", "set", DEMO_VAR, "--body", String(on)];
const DEPLOY_RUNS = [
  "run",
  "list",
  "--workflow",
  "deploy.yml",
  "--limit",
  "20",
  "--json",
  "databaseId,status,conclusion,createdAt,event",
];
const MAIN_CI = [
  "run",
  "list",
  "--workflow",
  "CI",
  "--branch",
  "main",
  "--event",
  "push",
  "--limit",
  "20",
  "--json",
  "databaseId,headSha,status,conclusion,updatedAt",
];

// --- commands ---------------------------------------------------------------------------------------------------

type Who = { me: Lane; others: string };

function who(deps: DemoDeps, files: DemoFiles): Who | string {
  const state = parseParallel(files.parallel);
  if (state.mode !== "parallel") return "parallel mode is off (progress/PARALLEL.md)";
  const me = laneFor(state, deps.user);
  if (!me) return `git user.name "${deps.user}" matches no lane in progress/PARALLEL.md`;
  const others =
    state.lanes
      .filter((l) => l.id !== me.id)
      .map((l) => l.id)
      .join(", ") || "—";
  return { me, others };
}

function mainCi(deps: DemoDeps): { green: string | null; running: number | null } {
  const r = deps.gh(MAIN_CI);
  return r.code === 0 ? greenMain(r.out) : { green: null, running: null };
}

async function healthLine(deps: DemoDeps): Promise<void> {
  const codes: string[] = [];
  let bad = false;
  for (const p of ["live", "ready", "worker"]) {
    const code = await deps.health(`/api/health/${p}`);
    if (code !== 200) bad = true;
    codes.push(`${p} ${code === null ? "no answer" : String(code)}`);
  }
  deps.say(`${bad ? "WARN staging health: " : "staging health: "}${codes.join(" · ")}`);
}

export async function demoStart(deps: DemoDeps, why: string): Promise<number> {
  const reason = why.trim();
  if (!reason) {
    deps.say('usage: pnpm parallel demo start "<why>"');
    return 1;
  }
  const files = deps.read();
  const w = who(deps, files);
  if (typeof w === "string") {
    deps.say(w);
    return 1;
  }
  const staging = parseParallel(files.parallel).staging;
  if (/^frozen/i.test(staging) && !isDemo(staging)) {
    const owner = heldBy(staging, w.me) ? "you" : "the other lane";
    deps.say(
      `staging is ${staging}: a check is using it. ${owner === "you" ? "Stop that work and run" : "Ask the other lane to finish and run"} \`pnpm parallel staging open\`, then \`pnpm parallel demo start\` again (nothing changed)`,
    );
    return 1;
  }

  // Pause first: from here no new staging deploy starts, so the in-progress check below can't be overtaken.
  const set = deps.gh(setPause(true));
  if (set.code !== 0) {
    deps.say(`could not set ${DEMO_VAR}: ${set.err.split("\n")[0] ?? ""} (nothing else changed)`);
    return 1;
  }
  deps.say(`staging deploys paused (${DEMO_VAR}=true)`);

  const list = deps.gh(DEPLOY_RUNS);
  const active = list.code === 0 ? activeRun(list.out) : { id: 0, status: "unreadable" };
  if (active) {
    deps.say(
      active.id === 0
        ? `could not read the Deploy runs (${list.err.split("\n")[0] ?? "bad output"}): a deploy may be running. Check \`gh run list --workflow deploy.yml\`, then run \`pnpm parallel demo start\` again (deploys stay paused meanwhile)`
        : `Deploy run ${String(active.id)} is ${active.status}: staging is changing. Wait for it (\`gh run view ${String(active.id)}\`), then run \`pnpm parallel demo start\` again (deploys stay paused meanwhile, so no new one starts)`,
    );
    return 1;
  }

  const ci = mainCi(deps);
  if (isDemo(staging)) deps.say(`demo already on (staging: ${staging}); nothing to change`);
  else
    deps.commit((cur) => {
      const now = parseParallel(cur.parallel).staging;
      if (isDemo(now)) return { ...cur, message: "demo already on" };
      return {
        parallel: setKey(
          cur.parallel,
          "Staging",
          demoStagingValue({
            developer: w.me.developer,
            since: deps.now(),
            greenSha: ci.green,
            why: reason,
          }),
        ),
        signals: prependSignal(cur.signals, [
          deps.now(),
          w.me.id,
          w.others,
          `**DEMO — stop now.** ${w.me.developer} is giving a demo on staging (${reason}): stop at the nearest clean point, \`/checkpoint\` to your wip branch, push nothing to main, stop local heavy jobs (gates, E2E, builds, servers), reply "stopped for the demo". Staging deploys are paused (\`${DEMO_VAR}\`)`,
          "staging",
          "a demo; `pnpm parallel demo end` when the human says it's over",
          "new",
        ]),
        message: `chore(parallel): DEMO on — staging deploys paused (lane ${w.me.id})`,
      };
    });

  deps.say(
    ci.green
      ? `staging should run green main ${ci.green.slice(0, 12)} (the newest green CI on main; no deploy running)`
      : "WARN could not read main's CI runs: check staging runs the latest green main",
  );
  if (ci.running !== null)
    deps.say(
      `CI ${String(ci.running)} is running on main: its staging deploy will be skipped (paused); \`demo end\` deploys it`,
    );
  await healthLine(deps);
  return 0;
}

export async function demoEnd(deps: DemoDeps): Promise<number> {
  const files = deps.read();
  const w = who(deps, files);
  if (typeof w === "string") {
    deps.say(w);
    return 1;
  }
  const clear = deps.gh(setPause(false));
  if (clear.code !== 0) {
    deps.say(
      `could not clear ${DEMO_VAR}: ${clear.err.split("\n")[0] ?? ""} (staging stays frozen; run \`pnpm parallel demo end\` again)`,
    );
    return 1;
  }
  deps.say(`staging deploys resumed (${DEMO_VAR}=false)`);

  const staging = parseParallel(files.parallel).staging;
  if (!isDemo(staging)) {
    deps.say(`no demo on (staging: ${staging}); nothing else to change`);
    return 0;
  }
  const recorded = demoGreenSha(staging);
  const ci = mainCi(deps);
  deps.commit((cur) => {
    if (!isDemo(parseParallel(cur.parallel).staging))
      return { ...cur, message: "demo already over" };
    return {
      parallel: setKey(cur.parallel, "Staging", "open"),
      signals: prependSignal(cur.signals, [
        deps.now(),
        w.me.id,
        w.others,
        `**DEMO over.** Staging deploys resumed; run \`/resume\` and carry on (landings allowed again)`,
        "staging",
        "your work",
        "new",
      ]),
      message: `chore(parallel): DEMO over — staging open, deploys resumed (lane ${w.me.id})`,
    };
  });

  if (ci.green && (recorded === null || !ci.green.startsWith(recorded))) {
    const d = deps.gh(deployDispatchArgs(ci.green));
    if (d.code !== 0) {
      deps.say(
        `WARN main moved during the demo but the staging deploy could not be dispatched (${d.err.split("\n")[0] ?? ""}): run \`gh workflow run deploy.yml --ref main -f environment=staging -f action=deploy -f sha=${ci.green}\``,
      );
      return 1;
    }
    deps.say(
      `main moved during the demo: staging deploy of ${ci.green.slice(0, 12)} dispatched (\`gh run list --workflow deploy.yml --limit 1\`)`,
    );
  } else if (ci.green) {
    deps.say(
      `staging already runs the newest green main (${ci.green.slice(0, 12)}): no deploy needed`,
    );
  } else {
    deps.say("WARN could not read main's CI runs: check staging runs the latest green main");
  }
  if (ci.running !== null)
    deps.say(
      `CI ${String(ci.running)} is running on main: its staging deploy follows automatically`,
    );
  return 0;
}
