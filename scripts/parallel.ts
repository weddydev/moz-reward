/**
 * `pnpm parallel …` — parallel mode (PX-01, docs/plans/parallel-mode.md; human, 3 Dec 2026).
 *
 *   status [--quick] [--land] [--json]   Merge Steward check (default). --quick: no fetch, no gh, never fails
 *                                        (pre-push). --land: also judge whether this branch may land now.
 *   next                                 What this lane does next (continue / start / fallback / idle).
 *   claim <item> [areas…]                Claim a queue item (the push to main is the lock).
 *                                        --adhoc: a fix-… or fu-<own lane>-… item that is in no queue (KI-249).
 *   release <item>                       Drop a claim without finishing it.
 *   done <item>                          Finished and on main: claim removed, landing slot freed.
 *   slot take <item> | slot free         The landing slot (one main push at a time).
 *   main red <why…> | main green         Mark main red (nobody else lands) or green again.
 *   staging freeze <why…> | staging open Freeze staging for a smoke, load test or seed reset.
 *   demo start <why…> | demo end         Demo freeze (PX-03): pause staging deploys (repo variable
 *                                        STAGING_DEPLOY_PAUSED), freeze staging as DEMO, SIGNALS row; end reverses
 *                                        it and deploys the newest green main if main moved (scripts/lib/demo.ts).
 *   lock <path> [item] | unlock <path>   Files only one lane may change at a time (LOCK_REQUIRED).
 *   mode on | mode off                   Switch parallel mode (only on the human's word).
 *   watch [--lane A|B] [--json]          The lane watcher's mechanical checks for both lanes, no model (PX-04,
 *                                        scripts/lib/parallel-watch.ts): OK/WATCH/ACT lines, JUDGE lines for the
 *                                        agent, signals to post, a verdict line; exit 2 on ACT. Read-only.
 *   signals [--wait]                     Open SIGNALS rows addressed to my lane. --wait: looks once a minute and ends
 *                                        when a new one lands (run in the background, its end wakes the session).
 *
 * Every edit is one commit of progress/PARALLEL.md (plus progress/SIGNALS.md for a demo) made on top of origin/main with git plumbing (the working tree
 * and the current branch are never touched) and pushed straight to main; a rejected push (the other lane moved
 * main) refetches, re-validates and retries. The pre-push hook sees a progress-only push and skips the gate.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { demoEnd, demoStart, type DemoDeps } from "./lib/demo";
import {
  addRow,
  adhocFor,
  describeNext,
  type Finding,
  heldBy,
  idsIn,
  isDemo,
  isDone,
  laneFor,
  type Lane,
  mainWorktree,
  nextFor,
  parseItem,
  parseParallel,
  type ParallelState,
  planMainSync,
  removeRows,
  setKey,
  stewardFindings,
  unmet,
  verdict,
} from "./lib/parallel";
import {
  type BranchReading,
  type CiReading,
  exitCode,
  formatWatch,
  istTime,
  watch as watchReport,
  type WatchFacts,
} from "./lib/parallel-watch";
import { fetchMain, line, readRows, waitForRow } from "./lib/signals.mjs";
import { DOCS_ONLY_GLOBS } from "./pre-push";
import { isDirectRun } from "../src/lib/is-direct-run";

export { describeNext };

const FILE = "progress/PARALLEL.md";
const SIGNALS_FILE = "progress/SIGNALS.md";
const CO_AUTHOR = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

function git(
  args: string[],
  opts: { input?: string; env?: Record<string, string>; cwd?: string | undefined } = {},
) {
  const r = spawnSync("git", args, {
    encoding: "utf8",
    cwd: opts.cwd,
    input: opts.input,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
  });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status ?? 1 };
}

const show = (ref: string, file: string): string | null => {
  const r = git(["show", `${ref}:${file}`]);
  return r.code === 0 ? r.out : null;
};

const now = (): string => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const branchFor = (item: string): string => `wip/${item.trim().replace(/\s+/g, "-")}`;

type Ctx = {
  user: string;
  text: string;
  state: ParallelState;
  me: Lane;
  phasesMd: string;
  phaseFiles: Map<string, string>;
};

function load(ref = "origin/main"): Ctx {
  const user = git(["config", "user.name"]).out;
  const text = show(ref, FILE) ?? readFileSync(FILE, "utf8");
  const state = parseParallel(text);
  // Off: no lane needed (the pre-push hook calls `status --quick` on every push, parallel or not).
  const me =
    laneFor(state, user) ??
    (state.mode === "off" ? { id: "-", developer: user, match: "\u0000", ranges: [] } : null);
  if (!me) {
    throw new Error(
      `git user.name "${user}" matches no lane in ${FILE} (Lanes table, Match column): fix the table or your git name`,
    );
  }
  const phasesMd = show(ref, "docs/PHASES.md") ?? "";
  const phases = new Set(
    [...state.queues.values()]
      .flat()
      .map((raw) => parseItem(raw).phase)
      .filter(Boolean),
  );
  const phaseFiles = new Map<string, string>();
  for (const p of phases) phaseFiles.set(p, show(ref, `docs/phases/${p}.md`) ?? "");
  return { user, text, state, me, phasesMd, phaseFiles };
}

// ---------------------------------------------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------------------------------------------

function changedFiles(base: string, head: string | null, cwd?: string): string[] {
  const mb = git(["merge-base", base, head ?? "HEAD"], { cwd }).out;
  if (!mb) return [];
  const args = head
    ? ["diff", "--name-only", "--no-renames", mb, head]
    : ["diff", "--name-only", "--no-renames", mb];
  return git(args, { cwd }).out.split("\n").filter(Boolean);
}

/** Conflicted files of a three-way merge of a and b (git ≥ 2.38), [] when clean, null when unknown. */
function conflicts(a: string, b: string, cwd?: string): string[] | null {
  const r = git(["merge-tree", "--write-tree", "--name-only", "--no-messages", a, b], { cwd });
  if (r.code === 0) return [];
  if (r.code === 1) return r.out.split("\n").slice(1).filter(Boolean);
  return null;
}

/**
 * How many code commits `base` has that `head` lacks. Docs/progress commits (claims, checkpoints) don't count: they
 * land by a merge the hook accepts (ciVerdict). 0 also when merging `base` into `head` would leave `head`'s code
 * exactly as it is: CI has then checked the very code that lands (a `--no-ff` merge commit of work the branch is
 * stacked on; it cost C-313 a CI round, 23 Dec 2026). A conflict or an unreadable ref never counts as up to date.
 */
export function codeBehind(head: string, base: string, cwd?: string): number {
  const code = ["--", ".", ...DOCS_ONLY_GLOBS.map((g) => `:(glob,exclude)${g}`)];
  const listed = git(["rev-list", "--count", `${head}..${base}`, ...code], { cwd });
  if (listed.code !== 0) return 1;
  const count = Number(listed.out || "0");
  if (count === 0) return 0;
  const merged = git(["merge-tree", "--write-tree", "--no-messages", head, base], { cwd });
  const tree = merged.code === 0 ? merged.out.split("\n")[0] : undefined;
  if (!tree) return count;
  return git(["diff", "--quiet", head, tree, ...code], { cwd }).code === 0 ? 0 : count;
}

/** Identity for the throwaway commits laneOverlap writes (never pushed, never on a branch; gc drops them). */
const STEWARD_ID = {
  GIT_AUTHOR_NAME: "parallel steward",
  GIT_AUTHOR_EMAIL: "steward@localhost",
  GIT_COMMITTER_NAME: "parallel steward",
  GIT_COMMITTER_EMAIL: "steward@localhost",
};

/**
 * Files where two lanes' branches change the same lines, counting each branch's own work only (fu-B-steward,
 * 13 Dec 2026). A plain merge of the two branches measures a branch that is behind main from its old base, so
 * whatever main gained since (another landing's migrations, a squash merge that reworked its own lines) showed
 * as an overlap with an unrelated branch. Here each branch is first merged onto `base` (a throwaway commit whose
 * only parent is `base`), and the two results are merged with `base` as their merge base: only the lines each
 * branch adds beyond main can meet. A branch that conflicts with main can't be put on it; then the answer is the
 * files both branches change themselves (each diffed from its merge base with main), which may over-report
 * but never counts main's changes. null when unknown.
 */
export function laneOverlap(
  mine: string,
  theirs: string,
  base = "origin/main",
  cwd?: string,
): string[] | null {
  const baseRev = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd }).out;
  if (!baseRev) return null;
  const onBase = (ref: string): string | null => {
    const merged = git(["merge-tree", "--write-tree", "--no-messages", base, ref], { cwd });
    const tree = merged.code === 0 ? merged.out.split("\n")[0] : undefined;
    if (!tree) return null;
    const c = git(["commit-tree", tree, "-p", baseRev, "-m", "parallel steward: branch on main"], {
      cwd,
      env: STEWARD_ID,
    });
    return c.code === 0 && c.out ? c.out : null;
  };
  const a = onBase(mine);
  const b = onBase(theirs);
  if (a && b) return conflicts(a, b, cwd);
  const theirFiles = new Set(changedFiles(base, theirs, cwd));
  return changedFiles(base, mine, cwd).filter((f) => theirFiles.has(f));
}

function mainCi(): "green" | "red" | "running" | "unknown" {
  const r = spawnSync(
    "gh",
    [
      "run",
      "list",
      "--branch",
      "main",
      "--workflow",
      "CI",
      // Push runs only (human, 11 Dec 2026, CLAUDE.md "Lanes don't wait on each other"): a red manual every-spec,
      // nightly or spec-repeat run is its test owner's to fix and blocks no landing.
      "--event",
      "push",
      "--limit",
      "1",
      "--json",
      "status,conclusion",
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) return "unknown";
  try {
    const [run] = JSON.parse(r.stdout) as { status: string; conclusion: string }[];
    if (!run) return "unknown";
    if (run.status !== "completed") return "running";
    return run.conclusion === "success"
      ? "green"
      : run.conclusion === "cancelled"
        ? "unknown"
        : "red";
  } catch {
    return "unknown";
  }
}

function idsOn(ref: string | null): Set<string> {
  // `-w`, not `\b`: git grep's POSIX ERE on macOS has no `\b` and matched nothing (KI-269).
  const pattern = "(C|KI|H|T)-[0-9]+";
  const args = ref
    ? ["grep", "-h", "-o", "-w", "-E", pattern, ref, "--", "progress", "docs"]
    : ["grep", "-h", "-o", "-w", "-E", pattern, "--", "progress", "docs"];
  return idsIn(git(args).out);
}

function status(flags: Set<string>): number {
  const quick = flags.has("--quick");
  if (!quick) git(["fetch", "--quiet", "origin", "--prune"]);
  const ctx = load();
  if (ctx.state.mode !== "parallel") {
    process.stdout.write("[parallel] mode off: serial protocol (Baton line in PROGRESS.md)\n");
    return 0;
  }
  const { state, me } = ctx;
  const branch = git(["branch", "--show-current"]).out;
  const myBranch = branch && branch !== "main" ? branch : null;
  const others = state.claims
    .filter((c) => c.lane !== me.id && !isDone(parseItem(c.item), ctx.phasesMd, state.done))
    .map((c) => {
      const ref = `origin/${c.branch}`;
      const exists = git(["rev-parse", "--verify", "--quiet", ref]).code === 0;
      const ct = exists ? Number(git(["log", "-1", "--format=%ct", ref]).out) : NaN;
      return {
        lane: c.lane,
        item: c.item,
        branch: c.branch,
        exists,
        files: exists ? changedFiles("origin/main", ref) : [],
        conflictsWithMine: exists && myBranch ? laneOverlap("HEAD", ref) : null,
        lastCommitHoursAgo: Number.isFinite(ct) ? (Date.now() / 1000 - ct) / 3600 : null,
      };
    });
  const mainIds = idsOn("origin/main");
  const findings: Finding[] = stewardFindings({
    me,
    state,
    myBranch,
    myFiles: myBranch ? changedFiles("origin/main", null) : [],
    behindMain: myBranch ? codeBehind("HEAD", "origin/main") : 0,
    conflictsWithMain: myBranch ? conflicts("origin/main", "HEAD") : [],
    others,
    mainMigrations: git(["ls-tree", "--name-only", "origin/main", "drizzle/"])
      .out.split("\n")
      .filter((f) => /^drizzle\/\d{4}_[\w-]+\.sql$/.test(f)),
    newIds: [...idsOn(null)].filter((id) => !mainIds.has(id)),
    mainCi: quick ? "unknown" : mainCi(),
    landing: flags.has("--land"),
  });
  const next = nextFor(state, me.id, ctx);
  const v = verdict(findings);
  if (flags.has("--json")) {
    process.stdout.write(
      `${JSON.stringify({ lane: me.id, next, findings, verdict: v }, null, 2)}\n`,
    );
  } else {
    const say = (s: string) => process.stdout.write(`${s}\n`);
    say(`[parallel] lane ${me.id} (${me.developer})${myBranch ? ` on ${myBranch}` : " on main"}`);
    say(`[parallel] main: ${state.main} · staging: ${state.staging} · landing: ${state.landing}`);
    for (const f of findings) say(`${f.level.toUpperCase().padEnd(5)} ${f.what} → ${f.action}`);
    say(`[parallel] next for you: ${describeNext(next)}`);
    say(`[parallel] ${v}${flags.has("--land") ? " (landing check)" : ""}`);
  }
  return quick || v !== "BLOCKED" ? 0 : 1;
}

// ---------------------------------------------------------------------------------------------------------------
// watch (PX-04): read-only readings for scripts/lib/parallel-watch.ts
// ---------------------------------------------------------------------------------------------------------------

function gh(args: string[]): { ok: true; out: string } | { ok: false; error: string } {
  const r = spawnSync("gh", args, { encoding: "utf8", timeout: 30_000 });
  if (r.status === 0) return { ok: true, out: r.stdout };
  const why = (r.stderr || String(r.error ?? "") || `exit ${String(r.status)}`).trim();
  return { ok: false, error: why.split("\n")[0] ?? why };
}

/** The newest run of a workflow (optionally on a branch, for one event). */
export function ciReading(
  workflow: string,
  opts: { branch?: string; event?: string } = {},
  run: typeof gh = gh,
): CiReading {
  const args = ["run", "list", "--workflow", workflow, "--limit", "1"];
  if (opts.branch) args.push("--branch", opts.branch);
  if (opts.event) args.push("--event", opts.event);
  const r = run([...args, "--json", "databaseId,status,conclusion,headSha,createdAt"]);
  if (!r.ok) return { ok: false, error: r.error };
  try {
    const [x] = JSON.parse(r.out) as {
      databaseId: number;
      status: string;
      conclusion: string;
      headSha: string;
      createdAt: string;
    }[];
    return {
      ok: true,
      run: x
        ? {
            id: x.databaseId,
            status: x.status,
            conclusion: x.conclusion,
            headSha: x.headSha,
            createdAt: x.createdAt,
          }
        : null,
    };
  } catch {
    return { ok: false, error: "unreadable gh output" };
  }
}

/** Lines a branch adds in progress/ and docs/ (its own diff from the merge base with origin/main). */
function addedLines(ref: string): { file: string; line: string }[] {
  const mb = git(["merge-base", "origin/main", ref]).out;
  if (!mb) return [];
  const out: { file: string; line: string }[] = [];
  let file = "";
  for (const line of git(["diff", "--unified=0", mb, ref, "--", "progress", "docs"]).out.split(
    "\n",
  )) {
    if (line.startsWith("+++ b/")) file = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++"))
      out.push({ file, line: line.slice(1) });
  }
  return out;
}

function watchCmd(flags: Set<string>, args: string[]): number {
  const fetched = git(["fetch", "--quiet", "origin", "--prune"]);
  const ctx = load();
  if (ctx.state.mode !== "parallel") {
    process.stdout.write("[watch] mode off: no lanes to watch\n[watch] OK\n");
    return 0;
  }
  const { state } = ctx;
  const laneArg = (
    [...flags].find((x) => x.startsWith("--lane="))?.slice("--lane=".length) ?? args[0]
  )?.toUpperCase();
  const caller = laneArg && state.lanes.some((l) => l.id === laneArg) ? laneArg : ctx.me.id;
  const open = state.claims.filter((c) => !isDone(parseItem(c.item), ctx.phasesMd, state.done));
  const branches = new Map<string, BranchReading>();
  for (const c of open) {
    if (branches.has(c.branch)) continue;
    const ref = `origin/${c.branch}`;
    const head = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).out || null;
    branches.set(c.branch, {
      branch: c.branch,
      head,
      committedAt: head ? Number(git(["log", "-1", "--format=%ct", ref]).out) || null : null,
      files: head ? changedFiles("origin/main", ref) : [],
      added: head ? addedLines(ref) : [],
      ci: head ? ciReading("CI", { branch: c.branch }) : { ok: true, run: null },
    });
  }
  const overlaps: WatchFacts["overlaps"] = [];
  for (const a of open) {
    for (const b of open) {
      if (a.lane >= b.lane || !branches.get(a.branch)?.head || !branches.get(b.branch)?.head)
        continue;
      overlaps.push({
        a: a.branch,
        b: b.branch,
        files: laneOverlap(`origin/${a.branch}`, `origin/${b.branch}`),
      });
    }
  }
  const paused = gh(["variable", "get", "STAGING_DEPLOY_PAUSED"]);
  const deployPaused: WatchFacts["deployPaused"] = paused.ok
    ? paused.out.trim() === "true"
      ? "true"
      : "false"
    : /not found/i.test(paused.error)
      ? "false"
      : { error: paused.error };
  let demoPushes: number | null = null;
  const demoSince = isDemo(state.staging) ? istTime(state.staging) : null;
  if (demoSince !== null) {
    const r = git([
      "rev-list",
      "--count",
      `--since=${new Date(demoSince).toISOString()}`,
      "origin/main",
      "--",
      ".",
      ...DOCS_ONLY_GLOBS.map((g) => `:(glob,exclude)${g}`),
    ]);
    demoPushes = r.code === 0 ? Number(r.out) : null;
  }
  const wip = git([
    "for-each-ref",
    "--format=%(refname:lstrip=2)|%(committerdate:unix)|%(authorname)",
    "refs/remotes/origin/wip/",
  ])
    .out.split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", ct = "0", author = ""] = line.split("|");
      const branch = ref.replace(/^origin\//, "");
      const recent = Date.now() / 1000 - Number(ct) < 3 * 3600;
      return {
        branch,
        committedAt: Number(ct),
        author,
        // Only recent ones are checked; is-ancestor costs a call each.
        merged: recent ? git(["merge-base", "--is-ancestor", ref, "origin/main"]).code === 0 : true,
      };
    });
  const report = watchReport({
    now: Date.now(),
    caller,
    state,
    progress: show("origin/main", "progress/PROGRESS.md") ?? "",
    signals: show("origin/main", SIGNALS_FILE) ?? "",
    phasesMd: ctx.phasesMd,
    phaseFiles: ctx.phaseFiles,
    branches,
    overlaps,
    mainIds: idsOn("origin/main"),
    mainMigrations: git(["ls-tree", "--name-only", "origin/main", "drizzle/"])
      .out.split("\n")
      .filter((f) => /^drizzle\/\d{4}_[\w-]+\.sql$/.test(f)),
    mainCi: ciReading("CI", { branch: "main", event: "push" }),
    deploy: ciReading("Deploy"),
    deployPaused,
    demoPushes,
    wip,
    fetchError: fetched.code === 0 ? null : fetched.err.split("\n")[0] || "git fetch failed",
  });
  process.stdout.write(
    flags.has("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : `${formatWatch(report).join("\n")}\n`,
  );
  return exitCode(report);
}

// ---------------------------------------------------------------------------------------------------------------
// signals: what the other lane wrote to mine (scripts/lib/signals.mjs; the hook signals-hook.mjs reads the same rows)
// ---------------------------------------------------------------------------------------------------------------
async function signalsCmd(flags: Set<string>): Promise<number> {
  const cwd = process.cwd();
  const look = () => {
    const fetched = fetchMain(cwd, 30_000);
    const { lane, rows } = readRows(cwd);
    if (fetched && !lane)
      fail(`git user.name "${git(["config", "user.name"]).out}" matches no lane in ${FILE}`);
    return { fetched, rows };
  };
  const print = (text: string) => process.stdout.write(`[signals] ${text}\n`);
  // Rows already printed on this laptop, so that one that lands between two waits still ends the next one.
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).out;
  const shownFile = path.join(common, "moz-signals-shown");
  const remember = (keys: string[]) => {
    writeFileSync(shownFile, keys.join("\n"));
  };
  if (!flags.has("--wait")) {
    const { fetched, rows } = look();
    if (!fetched) print("fetch failed: this is what the last look brought");
    for (const r of rows) print(line(r));
    if (rows.length === 0) print("no open row for my lane");
    remember(rows.map((r) => r.key));
    return fetched ? 0 : 1;
  }
  let known: string[] = [];
  try {
    known = readFileSync(shownFile, "utf8").split("\n");
  } catch {
    // first look on this laptop
  }
  const every = Number([...flags].find((x) => x.startsWith("--every="))?.slice(8) ?? 60) * 1000;
  print("waiting for a new row for my lane");
  const fresh = await waitForRow({
    look,
    known: new Set(known),
    pause: () => new Promise((r) => setTimeout(r, every)),
    say: print,
  });
  for (const r of fresh) print(line(r));
  print("answer with a row of your own, then start `pnpm parallel signals --wait` again");
  remember([...known, ...fresh.map((r) => r.key)]);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// edits: one plumbing commit on origin/main, pushed, retried on a race
// ---------------------------------------------------------------------------------------------------------------

/** `signals`: SIGNALS.md's new text, committed with PARALLEL.md in the same commit (the demo freeze). */
type Edit = (ctx: Ctx) => { text: string; message: string; signals?: string };

function commitToMain(edit: Edit): void {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const f = git(["fetch", "--quiet", "origin", "main"]);
    if (f.code !== 0) throw new Error(`git fetch failed: ${f.err}`);
    const ctx = load();
    const { text, message, signals } = edit(ctx);
    const signalsNow = signals === undefined ? null : (show("origin/main", SIGNALS_FILE) ?? "");
    if (text === ctx.text && (signals === undefined || signals === signalsNow)) {
      process.stdout.write(`[parallel] nothing to change (${message})\n`);
      return;
    }
    const parent = git(["rev-parse", "origin/main"]).out;
    const blobOf = (t: string): string =>
      git(["hash-object", "-w", "--stdin"], { input: t.endsWith("\n") ? t : `${t}\n` }).out;
    const blob = blobOf(text);
    const dir = mkdtempSync(path.join(tmpdir(), "moz-parallel-"));
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    try {
      git(["read-tree", parent], { env });
      git(["update-index", "--cacheinfo", `100644,${blob},${FILE}`], { env });
      if (signals !== undefined && signals !== signalsNow)
        git(["update-index", "--cacheinfo", `100644,${blobOf(signals)},${SIGNALS_FILE}`], { env });
      const tree = git(["write-tree"], { env }).out;
      const commit = git([
        "commit-tree",
        tree,
        "-p",
        parent,
        "-m",
        `${message}\n\n${CO_AUTHOR}`,
      ]).out;
      const push = git(["push", "--quiet", "origin", `${commit}:refs/heads/main`]);
      if (push.code === 0) {
        git(["fetch", "--quiet", "origin", "main"]);
        syncLocalMain();
        process.stdout.write(`[parallel] ${message} — on main as ${commit.slice(0, 7)}\n`);
        return;
      }
      process.stderr.write(
        `[parallel] push rejected (attempt ${String(attempt)}), re-checking: ${push.err.split("\n")[0] ?? ""}\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  throw new Error("main kept moving: four attempts rejected; run the command again");
}

/**
 * Keep the local main in step with origin/main when that's a fast-forward (never touches other branches). A
 * worktree that has main checked out is never moved, clean or not (KI-304; code review 8 Dec: a job may be
 * running from it): main stays where it is and one stderr line names the command to run there.
 */
function syncLocalMain(): void {
  const onMain = git(["branch", "--show-current"]).out === "main";
  const ff = git(["merge-base", "--is-ancestor", "main", "origin/main"]).code === 0;
  const worktree = onMain ? null : mainWorktree(git(["worktree", "list", "--porcelain"]).out);
  const status =
    worktree === null
      ? null
      : git(["-C", worktree, "status", "--porcelain", "--untracked-files=no"]);
  const worktreeState =
    status === null || status.code !== 0 ? "unreadable" : status.out === "" ? "clean" : "dirty";
  const plan = planMainSync({ onMain, ff, worktree, worktreeState });
  switch (plan.kind) {
    case "none":
      return;
    case "merge-here":
      git(["merge", "--ff-only", "--quiet", "origin/main"]);
      return;
    case "update-ref":
      git(["update-ref", "refs/heads/main", "origin/main"]);
      return;
    case "skip-worktree": {
      const hint = `\`git -C ${plan.path} merge --ff-only origin/main\` when nothing runs there (KI-304)`;
      const why =
        plan.why === "behind"
          ? `${plan.path} has main checked out and is behind origin/main; run ${hint}`
          : plan.why === "dirty"
            ? `${plan.path} has main checked out with uncommitted changes; check \`git -C ${plan.path} status\`, then ${hint}`
            : `\`git -C ${plan.path} status\` failed (${status?.err.split("\n")[0] ?? "no output"}); check that worktree, then ${hint}`;
      process.stderr.write(`[parallel] local main not moved: ${why}\n`);
      return;
    }
  }
}

const fail = (why: string): never => {
  throw new Error(why);
};

/** `adhoc`: the item may be in no queue when it is an ad-hoc one of this lane (`adhocFor`); every other check stays. */
export function claimEdit(item: string, areas: string, adhoc = false): Edit {
  return (ctx) => {
    const { state, me } = ctx;
    if (state.mode !== "parallel") fail("parallel mode is off");
    const all = [...state.queues.entries()];
    const mayAdhoc = adhocFor(item, me.id);
    const owner =
      all.find(([, q]) => q.includes(item))?.[0] ?? (adhoc && mayAdhoc ? me.id : undefined);
    if (!owner)
      fail(
        `${item} is in no lane queue (PARALLEL.md "## Queues")${mayAdhoc ? "; an ad-hoc item is claimed with --adhoc" : ""}`,
      );
    if (isDone(parseItem(item), ctx.phasesMd, state.done)) fail(`${item} is already done`);
    const taken = state.claims.find((c) => c.item === item);
    if (taken) {
      if (taken.lane === me.id)
        return { text: ctx.text, message: `${item} already claimed by lane ${me.id}` };
      fail(`${item} is claimed by lane ${taken.lane} since ${taken.since}`);
    }
    const queuedBriefs = [...state.queues.values()].flat().filter((s) => / brief$/.test(s));
    const missing = unmet(parseItem(item), { ...ctx, queuedBriefs, done: state.done });
    if (missing.length > 0) fail(`${item} waits for ${missing.join(", ")} (not on main yet)`);
    if (owner !== me.id) {
      const n = nextFor(state, me.id, ctx);
      if (n.kind !== "fallback" || n.item !== item) {
        fail(
          `${item} belongs to lane ${owner ?? "?"}; the fallback rule allows only: ${describeNext(n)}`,
        );
      }
    }
    return {
      text: addRow(ctx.text, "Claims", [
        item,
        me.id,
        branchFor(item),
        now(),
        areas || "see the task's brief",
      ]),
      message: `chore(parallel): lane ${me.id} claims ${item}`,
    };
  };
}

/** The real world for scripts/lib/demo.ts: gh, origin/main's files, commitToMain, the public health URLs. */
function demoDeps(): DemoDeps {
  const files = () => ({
    parallel: show("origin/main", FILE) ?? readFileSync(FILE, "utf8"),
    signals: show("origin/main", SIGNALS_FILE) ?? "",
  });
  const host = /^APP_HOST=(.+)$/m
    .exec(readFileSync("infra/deploy/staging.env", "utf8"))?.[1]
    ?.trim();
  return {
    user: git(["config", "user.name"]).out,
    gh: (args) => {
      const r = spawnSync("gh", [...args], { encoding: "utf8", timeout: 60_000 });
      return {
        code: r.status ?? 1,
        out: r.stdout.trim(),
        err: (r.stderr || String(r.error ?? "")).trim(),
      };
    },
    read: files,
    commit: (edit) => {
      commitToMain((ctx) => {
        const next = edit({ parallel: ctx.text, signals: show("origin/main", SIGNALS_FILE) ?? "" });
        return { text: next.parallel, signals: next.signals, message: next.message };
      });
    },
    now,
    health: async (p) => {
      if (!host) return null;
      try {
        const res = await fetch(`https://${host}${p}`, {
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        return res.status;
      } catch {
        return null;
      }
    },
    say: (line) => process.stdout.write(`[parallel] ${line}\n`),
  };
}

function run(argv: string[]): number | Promise<number> {
  const [cmd = "status", ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const args = rest.filter((a) => !a.startsWith("--"));
  const who = (ctx: Ctx) => `${ctx.me.developer} (lane ${ctx.me.id})`;
  switch (cmd) {
    case "status":
      return status(flags);
    case "watch":
      return watchCmd(flags, args);
    case "signals":
      return signalsCmd(flags);
    case "next": {
      git(["fetch", "--quiet", "origin"]);
      const ctx = load();
      if (ctx.state.mode !== "parallel") {
        process.stdout.write("mode off\n");
        return 0;
      }
      process.stdout.write(`${describeNext(nextFor(ctx.state, ctx.me.id, ctx))}\n`);
      return 0;
    }
    case "claim": {
      const [item, ...areas] = args;
      if (!item) fail("usage: pnpm parallel claim <item> [areas…] [--adhoc]");
      commitToMain(claimEdit(item ?? "", areas.join(" "), flags.has("--adhoc")));
      return 0;
    }
    case "release":
    case "done": {
      const item = args.join(" ");
      if (!item) fail(`usage: pnpm parallel ${cmd} <item>`);
      commitToMain((ctx) => {
        let text = removeRows(ctx.text, "Claims", item);
        // A finished or released item gives back its file locks.
        for (const l of ctx.state.locks.filter((x) => x.lane === ctx.me.id && x.item === item)) {
          text = removeRows(text, "Shared-file locks", l.path);
        }
        const kind = parseItem(item).kind;
        if (
          cmd === "done" &&
          (kind === "brief" || kind === "process") &&
          !ctx.state.done.includes(item)
        ) {
          text = setKey(text, "Done", [...ctx.state.done, item].join(", "));
        }
        if (cmd === "done" && heldBy(ctx.state.landing, ctx.me)) {
          text = setKey(text, "Landing", "free");
        }
        return {
          text,
          message: `chore(parallel): lane ${ctx.me.id} ${cmd === "done" ? "finished" : "released"} ${item}`,
        };
      });
      return 0;
    }
    case "slot": {
      const [sub, ...item] = args;
      commitToMain((ctx) => {
        if (sub === "free")
          return {
            text: setKey(ctx.text, "Landing", "free"),
            message: `chore(parallel): landing slot free (${who(ctx)})`,
          };
        if (sub !== "take" || item.length === 0)
          fail("usage: pnpm parallel slot take <item> | slot free");
        const cur = ctx.state.landing;
        if (cur.toLowerCase() !== "free" && !heldBy(cur, ctx.me)) fail(`landing slot held: ${cur}`);
        return {
          text: setKey(
            ctx.text,
            "Landing",
            `${item.join(" ")} by ${ctx.me.developer} since ${now()}`,
          ),
          message: `chore(parallel): ${who(ctx)} takes the landing slot for ${item.join(" ")}`,
        };
      });
      return 0;
    }
    case "main": {
      const [sub, ...why] = args;
      commitToMain((ctx) => {
        if (sub === "green")
          return {
            text: setKey(ctx.text, "Main", "green"),
            message: `chore(parallel): main green (${who(ctx)})`,
          };
        if (sub !== "red" || why.length === 0)
          fail("usage: pnpm parallel main red <why…> | main green");
        return {
          text: setKey(ctx.text, "Main", `RED by ${ctx.me.developer} — ${why.join(" ")}`),
          message: `chore(parallel): main RED (${who(ctx)})`,
        };
      });
      return 0;
    }
    case "staging": {
      const [sub, ...why] = args;
      commitToMain((ctx) => {
        if (sub === "open")
          return {
            text: setKey(ctx.text, "Staging", "open"),
            message: `chore(parallel): staging open (${who(ctx)})`,
          };
        if (sub !== "freeze" || why.length === 0)
          fail("usage: pnpm parallel staging freeze <why…> | staging open");
        const cur = ctx.state.staging;
        if (/^frozen/i.test(cur) && !cur.toLowerCase().includes(ctx.me.match))
          fail(`staging already ${cur}`);
        return {
          text: setKey(
            ctx.text,
            "Staging",
            `frozen by ${ctx.me.developer} since ${now()} — ${why.join(" ")}`,
          ),
          message: `chore(parallel): staging frozen (${who(ctx)})`,
        };
      });
      return 0;
    }
    case "demo": {
      const [sub, ...why] = args;
      if (sub !== "start" && sub !== "end")
        fail('usage: pnpm parallel demo start "<why>" | demo end');
      git(["fetch", "--quiet", "origin", "main"]);
      const deps = demoDeps();
      return sub === "start" ? demoStart(deps, why.join(" ")) : demoEnd(deps);
    }
    case "lock":
    case "unlock": {
      const [file, ...item] = args;
      if (!file) fail(`usage: pnpm parallel ${cmd} <path>${cmd === "lock" ? " [item]" : ""}`);
      commitToMain((ctx) => {
        const held = ctx.state.locks.find((l) => l.path === file);
        if (cmd === "unlock") {
          if (held && held.lane !== ctx.me.id)
            fail(`${file ?? ""} is locked by lane ${held.lane}, not yours`);
          return {
            text: removeRows(ctx.text, "Shared-file locks", file ?? ""),
            message: `chore(parallel): lane ${ctx.me.id} unlocks ${file ?? ""}`,
          };
        }
        if (held) {
          if (held.lane === ctx.me.id)
            return { text: ctx.text, message: `${file ?? ""} already locked by you` };
          fail(`${file ?? ""} is locked by lane ${held.lane} (${held.item}) since ${held.since}`);
        }
        const mine = ctx.state.claims.find((c) => c.lane === ctx.me.id)?.item ?? "—";
        return {
          text: addRow(ctx.text, "Shared-file locks", [
            file ?? "",
            ctx.me.id,
            item.join(" ") || mine,
            now(),
          ]),
          message: `chore(parallel): lane ${ctx.me.id} locks ${file ?? ""}`,
        };
      });
      return 0;
    }
    case "mode": {
      const [sub] = args;
      if (sub !== "on" && sub !== "off") fail("usage: pnpm parallel mode on | mode off");
      commitToMain((ctx) => {
        if (!laneFor(ctx.state, ctx.user))
          fail(`git user.name "${ctx.user}" matches no lane in ${FILE}`);
        return {
          text: setKey(ctx.text, "Mode", sub === "on" ? "parallel" : "off"),
          message: `chore(parallel): parallel mode ${sub ?? ""} (${who(ctx)})`,
        };
      });
      return 0;
    }
    default:
      fail(`unknown command "${cmd}" (see the header of scripts/parallel.ts)`);
  }
  return 1;
}

if (isDirectRun(import.meta.url)) {
  const report = (e: unknown): void => {
    process.stderr.write(`[parallel] ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  };
  try {
    void Promise.resolve(run(process.argv.slice(2))).then((code) => {
      process.exitCode = code;
    }, report);
  } catch (e) {
    report(e);
  }
}
