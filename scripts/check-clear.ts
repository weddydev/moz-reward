/**
 * `pnpm clear:check` — is it safe for the human to `/clear` (or switch laptops) right now?
 * Claude runs it before every "Run `/clear`, then `/resume`" line (CLAUDE.md §1, human's standing rule,
 * 11 Nov 2026) and quotes its verdict. Read-only: it fetches, never commits or pushes.
 *
 * It proves what a fresh session needs to pick up exactly where this one stopped:
 *   1. nothing unsaved locally (clean tree, no stash);
 *   2. the current branch and main are on GitHub (upstream set, nothing ahead);
 *   3. the handoff on origin/main is current: PROGRESS "Last updated" and a SESSION_LOG entry are dated
 *      today, so is the "Updated" line of PHASES' "Where we are now", and when work sits on a wip branch, PROGRESS names that branch and its pushed HEAD;
 *   4. the folder the next chat opens in (the main worktree) holds origin/main's CLAUDE.md and commands: a chat
 *      loads them from disk, so an old copy means old rules (29 Dec 2026).
 * A checkout without a branch is fine when its commit is on origin/main; an untracked file is fine when the
 * handoff names it (the human's own file).
 * In parallel mode (PX-01, progress/PARALLEL.md on origin/main says `Mode: parallel`) the "Last updated" and
 * branch/HEAD checks read this developer's lane block in PROGRESS (`### Lane A · …`) instead of the whole file.
 */
import { spawnSync } from "node:child_process";
import { laneBlock, laneFor, parseParallel } from "./lib/parallel";
import { isDirectRun } from "../src/lib/is-direct-run";

export type ClearFacts = {
  today: string; // YYYY-MM-DD, local
  branch: string;
  dirty: readonly string[]; // `git status --porcelain` lines
  stashes: number;
  upstream: string | null; // e.g. origin/wip/P0-09
  aheadOfUpstream: number;
  mainAheadOfOrigin: number;
  head: string; // short sha of HEAD
  progress: string; // origin/main:progress/PROGRESS.md
  sessionLog: string; // origin/main:progress/SESSION_LOG.md
  phases: string; // origin/main:docs/PHASES.md
  parallel?: string; // origin/main:progress/PARALLEL.md ("" when absent)
  user?: string; // git user.name
  headOnMain?: boolean; // HEAD is an ancestor of origin/main
  chatFolder?: { path: string; stale: readonly string[] } | undefined; // main worktree; rule files unlike origin/main's
};

export type Check = { name: string; ok: boolean; detail: string };

/** "2026-12-01" as PHASES writes it: "1 Dec 2026". */
function trackerDate(today: string): string {
  const [year = "", month = "", day = ""] = today.split("-");
  const names = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  return `${String(Number(day))} ${names[Number(month) - 1] ?? ""} ${year}`;
}

export function clearChecks(f: ClearFacts): Check[] {
  const state = parseParallel(f.parallel ?? "");
  const lane = state.mode === "parallel" ? laneFor(state, f.user ?? "") : null;
  if (state.mode === "parallel" && !lane) {
    return [
      {
        name: "parallel mode: your lane",
        ok: false,
        detail: `git user.name "${f.user ?? ""}" matches no lane in PARALLEL.md`,
      },
    ];
  }
  const handoff = lane ? laneBlock(f.progress, lane.id) : f.progress;
  const where = lane ? `lane ${lane.id} block of PROGRESS` : "PROGRESS";
  const lastUpdated = /^- \*\*Last updated:\*\*(.*)$/m.exec(handoff)?.[1] ?? "";
  const tracker = /^\*\*Updated: ([^,*]+)/m.exec(f.phases)?.[1]?.trim() ?? "";
  const trackerOk = tracker === trackerDate(f.today);
  const detached = f.branch === "";
  const onWip = !detached && f.branch !== "main";
  const named = (line: string) => {
    const file = /^\?\? "?(.+?)"?$/.exec(line)?.[1];
    return file !== undefined && handoff.includes(file);
  };
  const dirty = f.dirty.filter((line) => !named(line));
  const stale = f.chatFolder?.stale ?? [];
  const checks: Check[] = [
    {
      name: "working tree clean",
      ok: dirty.length === 0,
      detail:
        dirty.length === 0
          ? ""
          : `${String(dirty.length)} changed: ${dirty.slice(0, 5).join(", ")}`,
    },
    {
      name: "no stashed work",
      ok: f.stashes === 0,
      detail: f.stashes ? `${String(f.stashes)} stash(es)` : "",
    },
    detached
      ? {
          name: "HEAD without a branch is on origin/main",
          ok: f.headOnMain === true,
          detail: f.headOnMain
            ? ""
            : "its commits are on no branch: `git switch -c wip/<id>`, push",
        }
      : {
          name: `branch ${f.branch} pushed`,
          ok: f.upstream !== null && f.aheadOfUpstream === 0,
          detail:
            f.upstream === null
              ? "no upstream: push with -u"
              : f.aheadOfUpstream > 0
                ? `${String(f.aheadOfUpstream)} commit(s) not on ${f.upstream}`
                : "",
        },
    {
      name: "main pushed",
      ok: f.mainAheadOfOrigin === 0,
      detail: f.mainAheadOfOrigin
        ? `${String(f.mainAheadOfOrigin)} commit(s) not on origin/main`
        : "",
    },
    {
      name: `${where} on origin/main updated today`,
      ok: lastUpdated.includes(f.today),
      detail: lastUpdated.includes(f.today) ? "" : `Last updated:${lastUpdated || " (missing)"}`,
    },
    {
      name: "SESSION_LOG on origin/main has an entry today",
      ok: f.sessionLog.split("\n").some((line) => line.startsWith(`## ${f.today}`)),
      detail: "",
    },
    {
      name: "PHASES tracker on origin/main updated today",
      ok: trackerOk,
      detail: trackerOk ? "" : `Updated: ${tracker || "(missing)"}`,
    },
  ];
  if (f.chatFolder) {
    checks.push({
      name: "the next chat's folder has main's rules",
      ok: stale.length === 0,
      detail:
        stale.length === 0
          ? ""
          : `${f.chatFolder.path} has old ${stale.slice(0, 5).join(", ")}: once its work is pushed, ` +
            "`git switch --detach origin/main` there",
    });
  }
  if (onWip) {
    checks.push({
      name: `handoff names ${f.branch} and its HEAD ${f.head}`,
      ok: handoff.includes(f.branch) && handoff.includes(f.head),
      detail: handoff.includes(f.branch)
        ? handoff.includes(f.head)
          ? ""
          : `${where} does not mention ${f.head} (the pushed HEAD)`
        : `${where} does not mention ${f.branch}`,
    });
  }
  return checks;
}

function git(args: string[]): { out: string; ok: boolean } {
  const r = spawnSync("git", args, { encoding: "utf8" });
  return { out: r.stdout.trim(), ok: r.status === 0 };
}

const RULE_FILES = ["CLAUDE.md", "AGENTS.md", ".claude"];

function chatFolder(): ClearFacts["chatFolder"] {
  // The first entry is always the main worktree.
  const path = /^worktree (.+)$/m.exec(git(["worktree", "list", "--porcelain"]).out)?.[1];
  if (!path) return undefined;
  const diff = git(["-C", path, "diff", "--name-only", "origin/main", "--", ...RULE_FILES]);
  return { path, stale: diff.ok ? diff.out.split("\n").filter(Boolean) : ["rules (unreadable)"] };
}

function gatherFacts(): ClearFacts {
  git(["fetch", "--quiet", "origin"]);
  const branch = git(["branch", "--show-current"]).out;
  const upstreamRes = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const upstream = upstreamRes.ok ? upstreamRes.out : null;
  const count = (range: string) => Number(git(["rev-list", "--count", range]).out || "0");
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    today: `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    branch,
    dirty: git(["status", "--porcelain"]).out.split("\n").filter(Boolean),
    stashes: git(["stash", "list"]).out.split("\n").filter(Boolean).length,
    upstream,
    aheadOfUpstream: upstream ? count(`${upstream}..HEAD`) : 0,
    mainAheadOfOrigin: count("origin/main..main"),
    head: git(["rev-parse", "--short=7", "HEAD"]).out,
    progress: git(["show", "origin/main:progress/PROGRESS.md"]).out,
    sessionLog: git(["show", "origin/main:progress/SESSION_LOG.md"]).out,
    phases: git(["show", "origin/main:docs/PHASES.md"]).out,
    parallel: git(["show", "origin/main:progress/PARALLEL.md"]).out,
    user: git(["config", "user.name"]).out,
    headOnMain: git(["merge-base", "--is-ancestor", "HEAD", "origin/main"]).ok,
    chatFolder: chatFolder(),
  };
}

function main(): void {
  const checks = clearChecks(gatherFacts());
  const say = (line: string) => process.stdout.write(`${line}\n`);
  for (const c of checks) {
    say(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  }
  const failed = checks.filter((c) => !c.ok).length;
  say(
    failed === 0
      ? "[clear:check] SAFE to /clear: everything is saved, pushed and in the handoff."
      : `[clear:check] NOT SAFE to /clear: ${String(failed)} check(s) failed.`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
}

if (isDirectRun(import.meta.url)) main();
