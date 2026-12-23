/**
 * `pnpm parallel watch` (PX-04; human, 16 Dec 2026, CLAUDE.md §4 "Token rules, round 3"): the mechanical part of
 * the `lane-watcher` agent (.claude/agents/lane-watcher.md) with no model. Both lanes' claims against the queue
 * order, branch HEADs against the lane blocks, push age, wip CI, the landing slot, staging and the demo freeze,
 * main's CI and Deploy, locks against claims, open SIGNALS rows, overlaps between the lanes' branches, migration
 * numbers and new IDs outside a lane's ranges. What needs judgement (scope drift: files outside the claimed areas
 * that the lane block doesn't name) comes out as a JUDGE line, and the caller runs the agent.
 *
 * Pure: every reading (git, gh, the clock) comes in through WatchFacts; the I/O is `watch` in scripts/parallel.ts.
 * Times in PARALLEL.md, PROGRESS.md and SIGNALS.md are IST wall-clock ("YYYY-MM-DD HH:MM"), whatever the zone of
 * the machine running this. Literal regexes only (Semgrep forbids building one from a variable).
 */
import {
  adhocFor,
  describeNext,
  heldBy,
  idsIn,
  inRanges,
  isDemo,
  isDone,
  laneBlock,
  type Lane,
  migrationFiles,
  migrationNo,
  needsLock,
  nextFor,
  type ParallelState,
  parseItem,
  tableRows,
  unmet,
} from "./parallel";

// ---------------------------------------------------------------------------------------------------------------
// Facts and report
// ---------------------------------------------------------------------------------------------------------------

export type CiRun = {
  id: number;
  status: string; // queued | in_progress | completed
  conclusion: string; // success | failure | cancelled | … ("" while running)
  headSha: string;
  createdAt: string; // ISO
};
/** The newest run of a workflow (null = none), or why it couldn't be read (gh rate limit, offline). */
export type CiReading = { ok: true; run: CiRun | null } | { ok: false; error: string };

export type BranchReading = {
  branch: string;
  head: string | null; // origin/<branch> HEAD; null = not on origin
  committedAt: number | null; // unix seconds of that commit
  files: string[]; // the branch's own changes (diff from its merge base with origin/main)
  added: { file: string; line: string }[]; // its own added lines in progress/ and docs/ (IDs, PHASES ticks)
  ci: CiReading;
};

export type WipActivity = { branch: string; committedAt: number; author: string; merged: boolean };

export type WatchFacts = {
  now: number; // ms
  caller: string; // lane id
  state: ParallelState;
  progress: string; // origin/main progress/PROGRESS.md
  signals: string; // origin/main progress/SIGNALS.md
  phasesMd: string;
  phaseFiles: ReadonlyMap<string, string>;
  branches: ReadonlyMap<string, BranchReading>; // per open claim's branch
  overlaps: { a: string; b: string; files: string[] | null }[]; // same lines changed on two lanes' branches
  mainIds: ReadonlySet<string>;
  mainMigrations: string[];
  mainCi: CiReading; // newest push run of CI on main
  deploy: CiReading; // newest Deploy run
  deployPaused: "true" | "false" | { error: string }; // repo variable STAGING_DEPLOY_PAUSED
  demoPushes: number | null; // code commits on main since the demo freeze (null = no demo or unknown)
  wip: WipActivity[]; // every origin/wip/* branch
  fetchError: string | null;
};

export type Level = "OK" | "WATCH" | "ACT";
export type WatchLine = { level: Level; text: string; signal?: boolean };
export type WatchReport = {
  time: string; // HH:MM IST
  caller: string;
  lanes: { id: string; developer: string; head: string; lines: WatchLine[] }[];
  main: { head: string; lines: WatchLine[] };
  judge: string[];
  signals: string[];
  human: string[];
  verdict: { level: Level; count: number; judge: number };
};

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

const MIN = 60_000;
const HOUR = 60 * MIN;
const IST_OFFSET = 5.5 * HOUR;

/** "YYYY-MM-DD HH:MM" (IST) → ms; null when the text has no such time. */
export function istTime(text: string): number | null {
  const m = /(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  const t = Date.parse(`${m[1] ?? ""}T${(m[2] ?? "").padStart(2, "0")}:${m[3] ?? ""}:00+05:30`);
  return Number.isNaN(t) ? null : t;
}

export function istParts(ms: number): { date: string; time: string } {
  const iso = new Date(ms + IST_OFFSET).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** "40 min", "2.7 h", "21 h". */
export function age(ms: number): string {
  const h = Math.max(0, ms) / HOUR;
  if (h < 1) return `${String(Math.round(h * 60))} min`;
  if (h < 10) return `${String(Number(h.toFixed(1)))} h`;
  return `${String(Math.round(h))} h`;
}

const short = (sha: string) => sha.slice(0, 7);
const cut = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const list = (xs: readonly string[], n = 4) =>
  xs.length > n ? `${xs.slice(0, n).join(", ")} +${String(xs.length - n)} more` : xs.join(", ");

/** `a{b,c}d{,e}` → every combination; each result cut at its first space ("ARCHITECTURE.md §10"). */
export function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  const close = open < 0 ? -1 : pattern.indexOf("}", open);
  if (open < 0 || close < 0) return [pattern.split(/\s/)[0] ?? ""];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  return pattern
    .slice(open + 1, close)
    .split(",")
    .flatMap((alt) => expandBraces(`${head}${alt.split(/\s/)[0] ?? ""}${tail}`));
}

/** A claimed area (folder, file, or `*` glob) covers a file. A plain name also covers it as a folder. */
export function globMatch(pattern: string, file: string): boolean {
  if (pattern === "") return false;
  if (!pattern.includes("*")) {
    if (pattern.endsWith("/")) return file.startsWith(pattern);
    return file === pattern || file.startsWith(`${pattern}/`);
  }
  const parts = pattern.split("*");
  const first = parts[0] ?? "";
  const last = parts.at(-1) ?? "";
  if (!file.startsWith(first) || !file.endsWith(last)) return false;
  let at = first.length;
  for (const mid of parts.slice(1, -1)) {
    const found = file.indexOf(mid, at);
    if (found < 0) return false;
    at = found + mid.length;
  }
  return at <= file.length - last.length;
}

const pathLike = (t: string) =>
  /^[\w.()[\]{},*@-]+(?:\/[\w.()[\]{},*@ §-]*)*$/.test(t) && /[/.]/.test(t);

/** Path patterns of a claim's Areas cell; null when it names none ("see the task's brief"). */
export function areaPatterns(cell: string): string[] | null {
  const pats = cell
    .split(/\s+/)
    .map((t) => t.replace(/^`|`$/g, ""))
    .filter(pathLike)
    .flatMap(expandBraces)
    .filter(Boolean);
  return pats.length > 0 ? pats : null;
}

/** Backtick-quoted paths in a lane block: files the lane has already named (e.g. "outside the claim's areas"). */
function namedInBlock(block: string): string[] {
  return [...block.matchAll(/`([^`\n]+)`/g)]
    .map((m) => m[1] ?? "")
    .filter(pathLike)
    .flatMap(expandBraces)
    .filter(Boolean);
}

const covered = (pats: readonly string[], file: string) => pats.some((p) => globMatch(p, file));

/** Files the scope check skips: shared progress files, phase briefs, Drizzle's generated meta. */
const SCOPE_FREE = (f: string) =>
  f.startsWith("progress/") || f.startsWith("docs/phases/") || f.startsWith("drizzle/meta/");

const CLOSED = /^(done|superseded|taken|closed|dropped|cancel|withdrawn|resolved|obsolete)/i;
const laneCell = (cell: string) => /\b([A-Z])\b/.exec(cell)?.[1] ?? "";

export type WaitRow = {
  since: string;
  waiting: string;
  on: string;
  needs: string;
  status: string;
  answered: boolean;
};

/** Open "Waiting on" rows (status not done/superseded/taken…); `answered` = the status says something. */
export function openWaits(signals: string): WaitRow[] {
  return tableRows(signals, "Waiting on", true)
    .filter((r) => r.length >= 4)
    .map((r) => {
      const status = r.length >= 6 ? (r.at(-1) ?? "") : "";
      return {
        since: r[0] ?? "",
        waiting: laneCell(r[1] ?? ""),
        on: laneCell(r[2] ?? ""),
        needs: r[3] ?? "",
        status,
      };
    })
    .filter((w) => !CLOSED.test(w.status))
    .map((w) => ({ ...w, answered: w.status !== "" && !/^(new|open|waiting)\b/i.test(w.status) }));
}

export type SignalRow = { when: string; from: string; to: string; ready: string; status: string };

const signalRows = (signals: string): SignalRow[] =>
  tableRows(signals, "Signals", true)
    .filter((r) => r.length >= 4)
    .map((r) => ({
      when: r[0] ?? "",
      from: laneCell(r[1] ?? ""),
      to: laneCell(r[2] ?? ""),
      ready: r[3] ?? "",
      status: r.length >= 7 ? (r.at(-1) ?? "") : "",
    }));

/** Signals rows nobody has taken yet (status empty, "new" or "open"; "info" and "taken …" are done with). */
export function untakenSignals(signals: string): SignalRow[] {
  return signalRows(signals).filter((s) => s.status === "" || /^(new|open)\b/i.test(s.status));
}

function laneOf(state: ParallelState, who: string): Lane | null {
  return state.lanes.find((l) => heldBy(who, l)) ?? null;
}

function ciLine(c: CiReading): string {
  if (!c.ok) return "CI unreadable";
  if (!c.run) return "no CI run";
  const { id, status, conclusion } = c.run;
  return status === "completed"
    ? `CI ${String(id)} ${conclusion === "success" ? "green" : conclusion}`
    : `CI ${String(id)} running`;
}

// ---------------------------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------------------------

export function watch(f: WatchFacts): WatchReport {
  const { state, now } = f;
  const today = istParts(now).date;
  const when = (t: string) => {
    const ms = istTime(t);
    if (ms === null) return t;
    const p = istParts(ms);
    return p.date === today ? p.time : `${p.date} ${p.time}`;
  };
  const queuedBriefs = [...state.queues.values()].flat().filter((s) => / brief$/.test(s));
  const ctx = { phasesMd: f.phasesMd, phaseFiles: f.phaseFiles, queuedBriefs, done: state.done };
  const open = state.claims.filter((c) => !isDone(parseItem(c.item), f.phasesMd, state.done));
  const judge: string[] = [];
  const human: string[] = [];
  const signals: string[] = [];
  const mainNumbers = new Set(f.mainMigrations.map(migrationNo));
  const waits = openWaits(f.signals);
  const untaken = untakenSignals(f.signals);

  const lanes = state.lanes.map((lane) => {
    const out: WatchLine[] = [];
    const add = (level: Level, text: string, signal = level !== "OK") =>
      out.push({ level, text, signal });
    const block = laneBlock(f.progress, lane.id);
    const named = namedInBlock(block);
    const mine = open.filter((c) => c.lane === lane.id);
    const heads: string[] = [];

    // Alive: the block.
    if (block === "") add("WATCH", `no "### Lane ${lane.id} ·" block in PROGRESS.md`);
    const updated = /^- \*\*Last updated:\*\*\s*(.*)$/m.exec(block)?.[1] ?? "";
    const updatedAt = istTime(updated);
    if (block !== "" && (updatedAt === null || istParts(updatedAt).date !== today)) {
      add("WATCH", `lane block last updated ${updatedAt === null ? "(no date)" : when(updated)}`);
    }
    const paused = /paused: usage limit until (\d{1,2}):(\d{2})/.exec(block);
    if (paused) {
      const until = `${String(paused[1]).padStart(2, "0")}:${String(paused[2])}`;
      let untilAt = updatedAt === null ? null : istTime(`${istParts(updatedAt).date} ${until}`);
      if (untilAt !== null && updatedAt !== null && untilAt < updatedAt) untilAt += 24 * HOUR;
      const late = untilAt !== null && now - untilAt > 30 * MIN;
      add(
        "WATCH",
        `paused (usage limit) until ${until} IST${late && untilAt !== null ? `, past by ${age(now - untilAt)} (did the restart timer fire?)` : ""}`,
        late,
      );
    }

    // Done but still claimed.
    for (const c of state.claims.filter(
      (x) => x.lane === lane.id && isDone(parseItem(x.item), f.phasesMd, state.done),
    )) {
      add("WATCH", `${c.item} is done on main but still claimed: \`pnpm parallel done ${c.item}\``);
    }

    // No claim: what's next, and a wait never posted.
    if (mine.length === 0) {
      const n = nextFor(state, lane.id, f);
      add("OK", `no claim; next: ${describeNext(n)}`);
      heads.push("no claim");
      if (n.kind === "idle" && !waits.some((w) => w.waiting === lane.id)) {
        add("WATCH", `idle on ${n.blockedOn} with no Waiting-on row in SIGNALS`);
      }
    }

    for (const c of mine) {
      const item = parseItem(c.item);
      const tag = `${c.item}: `;
      // Right item.
      const missing = unmet(item, ctx);
      const owner = [...state.queues].find(([, q]) => q.includes(c.item))?.[0];
      if (missing.length > 0) {
        add(
          "ACT",
          `${tag}claimed before ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} on main`,
        );
      } else if (!owner && adhocFor(c.item, lane.id)) {
        add("OK", `${tag}ad-hoc item, in no queue`, false);
      } else if (!owner) {
        add("WATCH", `${tag}in no lane queue`);
      } else if (owner !== lane.id) {
        add("OK", `${tag}fallback from lane ${owner}`, false);
      } else {
        const q = state.queues.get(lane.id) ?? [];
        const ahead = q
          .slice(0, q.indexOf(c.item))
          .find(
            (raw) =>
              !isDone(parseItem(raw), f.phasesMd, state.done) &&
              !state.claims.some((x) => x.item === raw) &&
              unmet(parseItem(raw), ctx).length === 0,
          );
        if (ahead)
          add(
            "WATCH",
            `${tag}claimed ahead of ready ${ahead} (queue order; fine if the human chose it)`,
          );
      }

      // Alive and saved: the branch on origin.
      const r = f.branches.get(c.branch);
      const since = istTime(c.since);
      if (!r || r.head === null) {
        const claimedAgo = since === null ? null : now - since;
        if (claimedAgo !== null && claimedAgo > 3 * HOUR) {
          add(
            "WATCH",
            `${tag}claimed ${age(claimedAgo)} ago, ${c.branch} not on origin (unpushed work?)`,
          );
        }
        heads.push(`${c.item} on ${c.branch} (not pushed)`);
        continue;
      }
      const pushedAgo = r.committedAt === null ? null : now - r.committedAt * 1000;
      heads.push(
        `${c.item} on ${c.branch} @${short(r.head)}${pushedAgo === null ? "" : `, pushed ${age(pushedAgo)} ago`}, ${ciLine(r.ci)}`,
      );
      // Quiet since the later of the last push and the claim (a close branch may predate its claim).
      const quiet =
        pushedAgo === null ? null : Math.min(pushedAgo, since === null ? pushedAgo : now - since);
      if (quiet !== null && quiet > 3 * HOUR) {
        add("WATCH", `${tag}no push for ${age(quiet)} (unpushed work?)`);
      }
      if (quiet !== null && quiet > 24 * HOUR) {
        human.push(
          `lane ${lane.id}'s claim ${c.item} has had no push for ${age(quiet)}: keep it claimed?`,
        );
      }
      if (block !== "" && !block.includes(short(r.head))) {
        add(
          "WATCH",
          `${tag}lane block doesn't name the pushed HEAD ${short(r.head)} of ${c.branch}`,
        );
      }

      // Healthy: the branch's CI.
      if (!r.ci.ok) {
        add("WATCH", `${tag}could not read CI for ${c.branch} (${cut(r.ci.error, 80)})`, false);
      } else if (!r.ci.run) {
        if (pushedAgo === null || pushedAgo > 10 * MIN)
          add("WATCH", `${tag}no CI run on ${c.branch}`);
      } else {
        const run = r.ci.run;
        const runAgo = now - Date.parse(run.createdAt);
        if (run.headSha !== r.head) {
          if (pushedAgo === null || pushedAgo > 10 * MIN) {
            add(
              "WATCH",
              `${tag}newest CI run ${String(run.id)} is for ${short(run.headSha)}, not HEAD ${short(r.head)}`,
            );
          }
        } else if (run.status !== "completed") {
          // running: the head line says so
        } else if (run.conclusion === "cancelled") {
          add(
            "WATCH",
            `${tag}CI ${String(run.id)} cancelled (a newer push, a time limit, or by hand?)`,
          );
        } else if (run.conclusion !== "success" && run.conclusion !== "skipped") {
          if (runAgo > HOUR) {
            add(
              "ACT",
              `${tag}CI ${String(run.id)} red on HEAD ${short(r.head)} for ${age(runAgo)}: fix it first`,
            );
          } else {
            add(
              "WATCH",
              `${tag}CI ${String(run.id)} red on HEAD ${short(r.head)} (${age(runAgo)}): fix in progress?`,
            );
          }
        }
      }

      // Rule slips on the branch.
      for (const file of r.files.filter(
        (x) => x === "progress/PROGRESS.md" || x === "progress/SESSION_LOG.md",
      )) {
        add("ACT", `${tag}${c.branch} changes ${file} (progress files live on main)`);
      }
      const ticks = r.added
        .filter((a) => a.file === "docs/PHASES.md")
        .map((a) => /^- \[x\] ((?:P\d|PD|S)-\d{2}[a-z]?) ·/.exec(a.line)?.[1])
        .filter((x): x is string => Boolean(x));
      if (ticks.length > 0)
        add(
          "ACT",
          `${tag}${c.branch} ticks PHASES.md (${ticks.join(", ")}): the tick goes on main`,
        );
      for (const file of r.files.filter(needsLock)) {
        const lock = state.locks.find((l) =>
          l.path.endsWith("/") ? file.startsWith(l.path) : l.path === file,
        );
        if (!lock)
          add("ACT", `${tag}changes ${file} without a lock (\`pnpm parallel lock ${file}\`)`);
        else if (lock.lane !== lane.id)
          add("ACT", `${tag}changes ${file}, locked by lane ${lock.lane} (${lock.item})`);
      }
      const newIds = [
        ...new Set(r.added.flatMap((a) => [...idsIn(a.line)]).filter((id) => !f.mainIds.has(id))),
      ].filter((id) => !inRanges(id, lane.ranges));
      if (newIds.length > 0) {
        add(
          "ACT",
          `${tag}new IDs outside lane ${lane.id}'s ranges: ${newIds.join(", ")} (renumber into ${lane.ranges
            .map((x) => `${x.prefix}-${String(x.from)}–${String(x.to)}`)
            .join(", ")})`,
        );
      }

      // Collisions.
      const myMigrations = migrationFiles(r.files).filter((m) => !f.mainMigrations.includes(m));
      for (const m of myMigrations.filter((x) => mainNumbers.has(migrationNo(x)))) {
        add(
          "WATCH",
          `${tag}migration ${migrationNo(m)} is already used on main (\`pnpm parallel:migrations\` after the rebase)`,
        );
      }
      for (const o of open.filter((x) => x.lane !== lane.id)) {
        const theirs = f.branches.get(o.branch);
        if (!theirs || theirs.head === null) continue;
        const ov = f.overlaps.find(
          (x) => (x.a === c.branch && x.b === o.branch) || (x.a === o.branch && x.b === c.branch),
        );
        if (ov?.files && ov.files.length > 0) {
          add(
            "WATCH",
            `${tag}same lines as ${o.branch} (lane ${o.lane}) in ${list(ov.files)}: second lander resolves`,
          );
        }
        const theirMigrations = migrationFiles(theirs.files).filter(
          (m) => !f.mainMigrations.includes(m),
        );
        if (myMigrations.length > 0 && theirMigrations.length > 0) {
          add(
            "WATCH",
            `${tag}both lanes add migrations (${myMigrations.map(migrationNo).join(", ")} here, ${theirMigrations
              .map(migrationNo)
              .join(", ")} on ${o.branch}): second lander runs \`pnpm parallel:migrations\``,
          );
        }
      }

      // Scope: mechanical part only; the judgement is the agent's.
      const own = areaPatterns(c.areas);
      const files = r.files.filter((x) => !SCOPE_FREE(x) && !covered(named, x));
      for (const o of open.filter((x) => x.lane !== lane.id)) {
        const theirs = areaPatterns(o.areas);
        if (!theirs) continue;
        const inTheirs = files.filter((x) => covered(theirs, x));
        if (inTheirs.length > 0) {
          judge.push(
            `lane ${lane.id} ${c.item}: ${String(inTheirs.length)} file(s) in lane ${o.lane}'s claimed areas (${list(inTheirs)})`,
          );
        }
      }
      if (own) {
        const others = open
          .filter((x) => x.lane !== lane.id)
          .map((x) => areaPatterns(x.areas) ?? []);
        const outside = files.filter((x) => !covered(own, x) && !others.some((p) => covered(p, x)));
        if (outside.length > 0) {
          judge.push(
            `lane ${lane.id} ${c.item}: ${String(outside.length)} file(s) outside the claimed areas (${list(outside)})`,
          );
        }
      }
    }

    // Unclaimed work on a wip branch.
    const claimed = new Set(state.claims.map((c) => c.branch));
    for (const w of f.wip) {
      if (w.merged || claimed.has(w.branch) || /^wip\/dbg-/.test(w.branch)) continue;
      const ago = now - w.committedAt * 1000;
      if (ago > 3 * HOUR || laneOf(state, w.author)?.id !== lane.id) continue;
      add(
        "WATCH",
        `${w.branch} has a commit ${age(ago)} ago but no claim (fine for a FOLLOWUPS/MEDIUM batch; else claim it)`,
        false,
      );
    }

    // Locks held for an item nobody claims.
    for (const l of state.locks.filter((x) => x.lane === lane.id)) {
      if (!open.some((c) => c.item === l.item)) {
        add(
          "WATCH",
          `lock ${l.path} held by lane ${lane.id} for ${l.item}, which isn't claimed (unlock it?)`,
        );
      }
    }

    // Talking: SIGNALS addressed to this lane.
    for (const w of waits.filter((x) => x.on === lane.id)) {
      const t = istTime(w.since);
      if (t === null || now - t <= 30 * MIN) continue;
      if (w.answered) {
        add(
          "WATCH",
          `open wait from lane ${w.waiting} since ${when(w.since)} (${age(now - t)}, answered: ${cut(w.status, 60)}): ${cut(w.needs, 80)}`,
          false,
        );
      } else {
        add(
          "ACT",
          `unanswered wait from lane ${w.waiting} since ${when(w.since)} (${age(now - t)}): ${cut(w.needs, 80)}`,
          false,
        );
      }
    }
    for (const s of untaken.filter((x) => x.to === lane.id)) {
      const t = istTime(s.when);
      if (t === null || now - t <= 30 * MIN) continue;
      add(
        "WATCH",
        `untaken signal from lane ${s.from} at ${when(s.when)} (${age(now - t)}): ${cut(s.ready, 80)}`,
        false,
      );
    }

    return {
      id: lane.id,
      developer: lane.developer,
      head: heads.join("; "),
      lines: out,
    };
  });

  // Main, slot, staging, demo.
  const main: WatchLine[] = [];
  const mainAdd = (level: Level, text: string, lane: string | null = null) => {
    main.push({ level, text });
    if (level !== "OK" && lane && lane !== f.caller) signals.push(`- to lane ${lane}: ${text}`);
  };
  if (f.fetchError)
    mainAdd("WATCH", `could not fetch origin (${cut(f.fetchError, 80)}): readings may be stale`);
  const markedRed = /^red/i.test(state.main);
  if (markedRed) mainAdd("WATCH", `main marked ${state.main}: nobody else lands until it's green`);
  if (!f.mainCi.ok) mainAdd("WATCH", `could not read main's CI (${cut(f.mainCi.error, 80)})`);
  else if (f.mainCi.run?.status === "completed") {
    const run = f.mainCi.run;
    if (run.conclusion === "cancelled")
      mainAdd(
        "WATCH",
        `main CI ${String(run.id)} on ${short(run.headSha)} was cancelled (re-run the failed jobs?)`,
      );
    else if (run.conclusion !== "success" && run.conclusion !== "skipped" && !markedRed)
      mainAdd(
        "ACT",
        `main CI ${String(run.id)} red on ${short(run.headSha)}: the lane that landed it runs \`pnpm parallel main red <why>\` and fixes it; nobody else lands`,
      );
  }
  const demo = isDemo(state.staging);
  if (!f.deploy.ok)
    mainAdd("WATCH", `could not read the latest Deploy run (${cut(f.deploy.error, 80)})`);
  else if (f.deploy.run) {
    const run = f.deploy.run;
    if (run.status !== "completed" && demo)
      mainAdd("ACT", `Deploy ${String(run.id)} running during the demo`);
    else if (run.status === "completed" && run.conclusion === "failure" && !markedRed)
      mainAdd(
        "ACT",
        `Deploy ${String(run.id)} failed on ${short(run.headSha)}: the lane that landed it marks main red and fixes it`,
      );
  }
  if (state.landing.toLowerCase() !== "free") {
    const since = istTime(state.landing);
    const holder = laneOf(state, state.landing)?.id ?? null;
    if (since !== null && now - since > 2 * HOUR)
      mainAdd("WATCH", `landing slot held ${age(now - since)}: ${state.landing}`, holder);
  }
  if (demo) {
    mainAdd("WATCH", `DEMO on (${cut(state.staging, 80)}): push nothing to main, no Deploy`);
    if (f.demoPushes !== null && f.demoPushes > 0)
      mainAdd("ACT", `${String(f.demoPushes)} code commit(s) pushed to main during the demo`);
  } else if (/^frozen/i.test(state.staging)) {
    const since = istTime(state.staging);
    const holder = laneOf(state, state.staging)?.id ?? null;
    if (since !== null && now - since > HOUR)
      mainAdd("WATCH", `staging frozen ${age(now - since)}: ${cut(state.staging, 80)}`, holder);
  }
  const lastDemoRow = signalRows(f.signals).find((s) => /\bDEMO\b/.test(s.ready));
  const demoLane = lastDemoRow?.from || laneOf(state, state.staging)?.id || "?";
  if (typeof f.deployPaused === "object") {
    mainAdd("WATCH", `could not read STAGING_DEPLOY_PAUSED (${cut(f.deployPaused.error, 80)})`);
  } else if (f.deployPaused === "true" && !demo) {
    mainAdd(
      "ACT",
      `STAGING_DEPLOY_PAUSED is true but staging isn't DEMO: lane ${demoLane} re-runs \`pnpm parallel demo end\``,
      demoLane,
    );
  } else if (f.deployPaused !== "true" && demo) {
    mainAdd(
      "ACT",
      `staging is DEMO but STAGING_DEPLOY_PAUSED isn't true: lane ${laneOf(state, state.staging)?.id ?? demoLane} re-runs \`pnpm parallel demo start\``,
      laneOf(state, state.staging)?.id ?? demoLane,
    );
  }

  // Signals to the other lane: its own findings, never the caller's (the caller acts on those itself).
  for (const l of lanes) {
    if (l.id === f.caller) continue;
    for (const x of l.lines)
      if (x.signal && x.level !== "OK") signals.push(`- to lane ${l.id}: ${x.text}`);
  }

  const all = [...lanes.flatMap((l) => l.lines), ...main];
  const acts = all.filter((x) => x.level === "ACT").length;
  const watches = all.filter((x) => x.level === "WATCH").length + judge.length;
  const mainCiText = f.mainCi.ok
    ? f.mainCi.run
      ? `${ciLine(f.mainCi)} on ${short(f.mainCi.run.headSha)}`
      : "no CI run"
    : "CI unreadable";
  const deployText = f.deploy.ok
    ? f.deploy.run
      ? `Deploy ${String(f.deploy.run.id)} ${f.deploy.run.status === "completed" ? f.deploy.run.conclusion : "running"}`
      : "no Deploy run"
    : "Deploy unreadable";
  return {
    time: istParts(now).time,
    caller: f.caller,
    lanes,
    main: {
      head: `main ${markedRed ? "RED" : "green"} (${mainCiText}) · ${deployText} · slot ${state.landing.toLowerCase() === "free" ? "free" : "held"} · staging ${demo ? "DEMO" : /^frozen/i.test(state.staging) ? "frozen" : "open"}`,
      lines: main,
    },
    judge,
    signals,
    human,
    verdict:
      acts > 0
        ? { level: "ACT", count: acts, judge: judge.length }
        : watches > 0
          ? { level: "WATCH", count: watches, judge: judge.length }
          : { level: "OK", count: 0, judge: 0 },
  };
}

export function formatWatch(r: WatchReport): string[] {
  const out = [`[watch] ${r.time} IST — called by lane ${r.caller}`];
  for (const l of r.lanes) {
    out.push(`Lane ${l.id} (${l.developer}) — ${l.head || "—"}`);
    const shown =
      l.lines.length > 0 ? l.lines : [{ level: "OK" as const, text: "nothing to act on" }];
    for (const x of shown) out.push(`  ${x.level}: ${x.text}`);
  }
  out.push(`Main/staging — ${r.main.head}`);
  for (const x of r.main.lines.length > 0
    ? r.main.lines
    : [{ level: "OK" as const, text: "nothing to act on" }])
    out.push(`  ${x.level}: ${x.text}`);
  for (const j of r.judge) out.push(`JUDGE: ${j}: run the lane-watcher agent to judge scope`);
  out.push(r.signals.length > 0 ? "Signals to post:" : "Signals to post: none");
  out.push(...r.signals);
  out.push(`For the human: ${r.human.length > 0 ? r.human.join("; ") : "none"}`);
  const v = r.verdict;
  out.push(
    v.level === "OK"
      ? "[watch] OK"
      : `[watch] ${v.level} ${String(v.count)}${v.judge > 0 ? ` · JUDGE ${String(v.judge)} (run the lane-watcher agent)` : ""}`,
  );
  return out;
}

export const exitCode = (r: WatchReport): number => (r.verdict.level === "ACT" ? 2 : 0);
