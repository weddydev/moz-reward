/**
 * Parallel mode (PX-01, docs/plans/parallel-mode.md; human, 3 Dec 2026): two developers work at once, each in a
 * lane, and land on main one at a time. Pure logic only (no git, no fs): parsing `progress/PARALLEL.md`, the
 * dependency rules from the phase files, which item a lane takes next, and the Merge Steward's findings.
 * The I/O lives in scripts/parallel.ts.
 */

// ---------------------------------------------------------------------------------------------------------------
// PARALLEL.md
// ---------------------------------------------------------------------------------------------------------------

export type IdRange = { prefix: string; from: number; to: number };
export type Lane = { id: string; developer: string; match: string; ranges: IdRange[] };
export type Claim = { item: string; lane: string; branch: string; since: string; areas: string };
export type FileLock = { path: string; lane: string; item: string; since: string };

export type ParallelState = {
  mode: "parallel" | "off";
  landing: string; // "free" or "<item> by <dev> since <time>"
  main: string; // "green" or "RED by <dev> — <why>"
  staging: string; // "open" or "frozen by <dev> since <time> — <why>"
  done: string[]; // queue items finished that PHASES.md doesn't tick (PX-01, P3 brief)
  lanes: Lane[];
  queues: Map<string, string[]>;
  claims: Claim[];
  locks: FileLock[];
};

/** `Name: value` lines. Literal regexes only (Semgrep forbids building one from a variable). */
const KEY_LINE = /^([A-Za-z]+):[ \t]*(.*)$/;
const key = (text: string, name: string): string => {
  for (const line of text.split("\n")) {
    const m = KEY_LINE.exec(line);
    if (m?.[1] === name) return (m[2] ?? "").trim();
  }
  return "";
};

/**
 * The table rows (cells trimmed) of the first table under `## <heading>`, header and separator dropped. `prefix`:
 * the heading only starts with `## <heading>` (SIGNALS.md's "## Waiting on (one row per …)").
 */
export function tableRows(text: string, heading: string, prefix = false): string[][] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) =>
    prefix ? l.trim().startsWith(`## ${heading}`) : l.trim() === `## ${heading}`,
  );
  if (start < 0) return [];
  const rows: string[][] = [];
  let seenHeader = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (!line.trim().startsWith("|")) {
      if (seenHeader && rows.length > 0 && line.trim() === "") break;
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
    if (!seenHeader) {
      seenHeader = true;
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows;
}

export function parseRanges(cell: string): IdRange[] {
  return [...cell.matchAll(/\b([A-Z]+)-(\d+)\s*[–-]\s*(\d+)\b/g)].map((m) => ({
    prefix: m[1] ?? "",
    from: Number(m[2]),
    to: Number(m[3]),
  }));
}

export function parseParallel(text: string): ParallelState {
  const queues = new Map<string, string[]>();
  for (const m of text.matchAll(/^Lane ([A-Z]) queue:[ \t]*(.*)$/gm)) {
    queues.set(
      m[1] ?? "",
      (m[2] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  const list = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x && x !== "none");
  return {
    mode: /^parallel\b/i.test(key(text, "Mode")) ? "parallel" : "off",
    landing: key(text, "Landing") || "free",
    main: key(text, "Main") || "green",
    staging: key(text, "Staging") || "open",
    done: list(key(text, "Done")),
    lanes: tableRows(text, "Lanes").map(([id = "", developer = "", match = "", ids = ""]) => ({
      id,
      developer,
      match: match.toLowerCase(),
      ranges: parseRanges(ids),
    })),
    queues,
    claims: tableRows(text, "Claims")
      .filter((r) => r[0] && r[0] !== "—")
      .map(([item = "", lane = "", branch = "", since = "", areas = ""]) => ({
        item,
        lane,
        branch,
        since,
        areas,
      })),
    locks: tableRows(text, "Shared-file locks")
      .filter((r) => r[0] && r[0] !== "—")
      .map(([path = "", lane = "", item = "", since = ""]) => ({ path, lane, item, since })),
  };
}

/** The lane whose `match` token appears in the git user name (case-insensitive), or null. */
export function laneFor(state: ParallelState, gitUser: string): Lane | null {
  const user = gitUser.toLowerCase();
  return state.lanes.find((l) => l.match !== "" && user.includes(l.match)) ?? null;
}

// --- edits (line-based, so the prose around the tables survives) ---------------------------------------------

export function setKey(text: string, name: string, value: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => KEY_LINE.exec(l)?.[1] === name);
  if (at < 0) throw new Error(`PARALLEL.md has no "${name}:" line`);
  lines[at] = `${name}: ${value}`;
  return lines.join("\n");
}

/** Refuses a cell with a `|` or a control character: some are free text, and either would break or forge a row. */
export function addRow(text: string, heading: string, cells: string[]): string {
  const bad = cells.find((c) => /[|\p{Cc}]/u.test(c));
  if (bad !== undefined)
    throw new Error(`a table cell can't hold "|" or a control character: ${JSON.stringify(bad)}`);
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) throw new Error(`PARALLEL.md has no "## ${heading}" section`);
  let last = -1;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("## ")) break;
    if (line.trim().startsWith("|")) last = i;
  }
  if (last < 0) throw new Error(`"## ${heading}" has no table`);
  const row = `| ${cells.join(" | ")} |`;
  // A placeholder row ("| — | … |") is replaced by the first real row.
  const placeholder = lines.findIndex(
    (l, i) => i > start && i <= last && /^\|\s*—\s*\|/.test(l.trim()),
  );
  if (placeholder >= 0) lines[placeholder] = row;
  else lines.splice(last + 1, 0, row);
  return lines.join("\n");
}

export function removeRows(text: string, heading: string, firstCell: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return text;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if ((lines[i] ?? "").startsWith("## ")) {
      end = i;
      break;
    }
  }
  const out = lines.filter((l, i) => {
    if (i <= start || i >= end || !l.trim().startsWith("|")) return true;
    const first = l.trim().replace(/^\|/, "").split("|")[0]?.trim();
    return first !== firstCell;
  });
  const cols =
    out
      .slice(start + 1)
      .find((l) => l.trim().startsWith("|"))
      ?.trim()
      .replace(/^\||\|$/g, "")
      .split("|").length ?? 1;
  // Keep a placeholder so the table never ends up header-only.
  const stillHasRows = tableRows(out.join("\n"), heading).length > 0;
  if (!stillHasRows) {
    const sep = out.findIndex((l, i) => i > start && /^\|\s*:?-+/.test(l.trim()));
    if (sep >= 0) out.splice(sep + 1, 0, `| ${Array<string>(cols).fill("—").join(" | ")} |`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Queue items and their dependencies (PHASES.md ticks + phase files' "Depends on:" lines)
// ---------------------------------------------------------------------------------------------------------------

export type ItemKind = "task" | "subphase-close" | "phase-close" | "brief" | "process";
export type Item = { raw: string; kind: ItemKind; id: string; phase: string };

/**
 * Task IDs (`(?:P\d|PD|S)-\d{2}[a-z]?`, kept literal in every regex below): `P2-12`, `PD-03`, `S-01`, or one
 * with a lowercase letter suffix for a task added later beside its parent (`P3-02b`, H-60). Process items
 * (`PX-01`) are not tasks.
 */
export function parseItem(raw: string): Item {
  const s = raw.trim();
  let m = /^(?:P\d|PD|S)-\d{2}[a-z]?$/.exec(s);
  if (m) return { raw: s, kind: "task", id: s, phase: s.slice(0, 2) };
  m = /^(P\d)-([A-Z]) close$/.exec(s);
  if (m) return { raw: s, kind: "subphase-close", id: `${m[1]}-${m[2]}`, phase: m[1] ?? "" };
  m = /^(P\d) close$/.exec(s);
  if (m) return { raw: s, kind: "phase-close", id: m[1] ?? "", phase: m[1] ?? "" };
  m = /^(P\d) brief$/.exec(s);
  if (m) return { raw: s, kind: "brief", id: s, phase: m[1] ?? "" };
  return { raw: s, kind: "process", id: s, phase: "" };
}

/**
 * Whether `raw` is a well-formed ad-hoc item of lane `laneId`: `fix-…` (either lane) or `fu-<lane>-…`. Such an item may
 * live in Claims without a Queue line (KI-249).
 */
export const adhocFor = (raw: string, laneId: string): boolean =>
  /^fix(?:-[a-z0-9]+)+$/.test(raw) || /^fu-([AB])(?:-[a-z0-9]+)+$/.exec(raw)?.[1] === laneId;

/** Tasks per sub-phase from PHASES.md (`**P2-B · …**` headings), in order. */
export function subphaseTasks(phasesMd: string): Map<string, { id: string; title: string }[]> {
  const out = new Map<string, { id: string; title: string }[]>();
  let current: string | null = null;
  for (const line of phasesMd.split("\n")) {
    const head = /^\*\*(P\d-[A-Z]) ·/.exec(line);
    if (head) {
      current = head[1] ?? null;
      out.set(current ?? "", []);
      continue;
    }
    if (line.startsWith("## ")) current = null;
    const task = TASK_LINE.exec(line);
    if (task && current) out.get(current)?.push({ id: task[2] ?? "", title: task[3] ?? "" });
  }
  return out;
}

/** PHASES.md task and close lines, parsed with literal regexes. */
const TASK_LINE = /^- \[([ x])\] ((?:P\d|PD|S)-\d{2}[a-z]?) · (.*)$/;
const CLOSE_LINE = /^- \[([ x])\] (P\d(?:-[A-Z])?) closed with/;
type PhaseTask = { done: boolean; id: string; title: string };

export function phaseTasks(phasesMd: string): PhaseTask[] {
  const out: PhaseTask[] = [];
  for (const line of phasesMd.split("\n")) {
    const m = TASK_LINE.exec(line);
    if (m) out.push({ done: m[1] === "x", id: m[2] ?? "", title: m[3] ?? "" });
  }
  return out;
}

export const ticked = (phasesMd: string, id: string): boolean =>
  phaseTasks(phasesMd).some((t) => t.id === id && t.done);

const closeTicked = (phasesMd: string, id: string): boolean =>
  phasesMd.split("\n").some((line) => {
    const m = CLOSE_LINE.exec(line);
    return m?.[1] === "x" && m[2] === id;
  });

export function isDone(item: Item, phasesMd: string, done: readonly string[]): boolean {
  switch (item.kind) {
    case "task":
      return ticked(phasesMd, item.id);
    case "subphase-close":
    case "phase-close":
      return closeTicked(phasesMd, item.id);
    case "brief":
    case "process":
      return done.includes(item.raw);
  }
}

/** Task IDs of a phase listed in PHASES.md (`- [ ] P2-12 · …`). */
export function phaseTaskIds(phasesMd: string, phase: string): string[] {
  return phaseTasks(phasesMd)
    .filter((t) => t.id.startsWith(`${phase}-`))
    .map((t) => t.id);
}

/** The `**Depends on:**` line of a task section in its phase file (`### P2-12 · …`). */
export function dependsLine(phaseFile: string, taskId: string): string {
  const lines = phaseFile.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`### ${taskId} `));
  if (at < 0) return "";
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith("### ") || line.startsWith("## ")) break;
    const m = /^\*\*Depends on:\*\*\s*(.*)$/.exec(line);
    if (m) return m[1] ?? "";
  }
  return "";
}

const HARDENING = /phase hardening/i;

/**
 * What must be on main before `item` can start, as human-readable requirement names with their state.
 * Rules (docs/plans/parallel-mode.md §2): a task's "Depends on:" task IDs ticked; "Pn complete" = the phase
 * close ticked; "all Pn tasks" = every other Pn task ticked; a task of a phase whose brief review sits in a
 * queue needs that brief first. A sub-phase close needs its tasks ticked except phase hardening (which may
 * follow the close); a phase close needs every task and sub-phase close of the phase. HUMAN_TASKS references
 * are not code dependencies (the task's own brief says what to mock until they exist).
 */
export function requirements(
  item: Item,
  ctx: {
    phasesMd: string;
    phaseFiles: ReadonlyMap<string, string>;
    queuedBriefs: readonly string[];
  },
): string[] {
  const reqs = new Set<string>();
  if (item.kind === "task") {
    const line = dependsLine(ctx.phaseFiles.get(item.phase) ?? "", item.id);
    for (const m of line.matchAll(/\b((?:P\d|PD|S)-\d{2}[a-z]?)\b/g)) reqs.add(m[1] ?? "");
    for (const m of line.matchAll(/\b(P\d) complete\b/g)) reqs.add(`${m[1] ?? ""} close`);
    for (const m of line.matchAll(/\ball (P\d) tasks\b/g)) {
      for (const id of phaseTaskIds(ctx.phasesMd, m[1] ?? "")) if (id !== item.id) reqs.add(id);
    }
    if (ctx.queuedBriefs.includes(`${item.phase} brief`)) reqs.add(`${item.phase} brief`);
  } else if (item.kind === "subphase-close") {
    for (const t of subphaseTasks(ctx.phasesMd).get(item.id) ?? []) {
      if (!HARDENING.test(t.title)) reqs.add(t.id);
    }
  } else if (item.kind === "phase-close") {
    for (const id of phaseTaskIds(ctx.phasesMd, item.phase)) reqs.add(id);
    for (const sp of subphaseTasks(ctx.phasesMd).keys()) {
      if (sp.startsWith(`${item.phase}-`)) reqs.add(`${sp} close`);
    }
  }
  reqs.delete(item.raw);
  return [...reqs];
}

export function unmet(
  item: Item,
  ctx: {
    phasesMd: string;
    phaseFiles: ReadonlyMap<string, string>;
    queuedBriefs: readonly string[];
    done: readonly string[];
  },
): string[] {
  return requirements(item, ctx).filter((r) => !isDone(parseItem(r), ctx.phasesMd, ctx.done));
}

// ---------------------------------------------------------------------------------------------------------------
// What a lane does next
// ---------------------------------------------------------------------------------------------------------------

export type Next =
  | { kind: "continue"; item: string; branch: string }
  | { kind: "start"; item: string; skipped?: string; waitingFor?: string[] }
  | { kind: "fallback"; item: string; from: string; blockedOn: string; waitingFor: string[] }
  | { kind: "idle"; blockedOn: string; waitingFor: string[] }
  | { kind: "finished" };

export function nextFor(
  state: ParallelState,
  laneId: string,
  ctx: { phasesMd: string; phaseFiles: ReadonlyMap<string, string> },
): Next {
  const queuedBriefs = [...state.queues.values()].flat().filter((s) => / brief$/.test(s));
  const full = { ...ctx, queuedBriefs, done: state.done };
  const open = state.claims.find(
    (c) => c.lane === laneId && !isDone(parseItem(c.item), ctx.phasesMd, state.done),
  );
  if (open) return { kind: "continue", item: open.item, branch: open.branch };
  const claimedByOther = (raw: string) =>
    state.claims.some((c) => c.item === raw && c.lane !== laneId);
  const mine = (state.queues.get(laneId) ?? []).filter(
    (raw) => !isDone(parseItem(raw), ctx.phasesMd, state.done) && !claimedByOther(raw),
  );
  const first = mine[0];
  if (first === undefined) {
    // Own queue empty: help the other lane (fallback), else finished.
    const help = fallbackItem(state, laneId, full);
    return help
      ? { kind: "fallback", item: help.item, from: help.from, blockedOn: "", waitingFor: [] }
      : { kind: "finished" };
  }
  const missing = unmet(parseItem(first), full);
  if (missing.length === 0) return { kind: "start", item: first };
  // Skip ahead in the own lane before borrowing from the other one: a later own item whose requirements are met.
  const ahead = mine.slice(1).find((raw) => unmet(parseItem(raw), full).length === 0);
  if (ahead !== undefined)
    return { kind: "start", item: ahead, skipped: first, waitingFor: missing };
  const help = fallbackItem(state, laneId, full);
  return help
    ? { kind: "fallback", item: help.item, from: help.from, blockedOn: first, waitingFor: missing }
    : { kind: "idle", blockedOn: first, waitingFor: missing };
}

/** One line for `pnpm parallel next` and the lane watch. */
export function describeNext(n: Next): string {
  switch (n.kind) {
    case "continue":
      return `continue ${n.item} on ${n.branch}`;
    case "start":
      return n.skipped
        ? `start ${n.item} (skipping ahead: ${n.skipped} waits for ${(n.waitingFor ?? []).join(", ")})`
        : `start ${n.item}`;
    case "fallback":
      return n.blockedOn
        ? `fallback: take ${n.item} from lane ${n.from} (${n.blockedOn} waits for ${n.waitingFor.join(", ")})`
        : `fallback: own queue finished; take ${n.item} from lane ${n.from}`;
    case "idle":
      return `nothing startable: ${n.blockedOn} waits for ${n.waitingFor.join(", ")} (do FOLLOWUPS / MEDIUM batches in your area meanwhile)`;
    case "finished":
      return "lane finished: nothing left in either queue for you";
  }
}

/**
 * The fallback (plan §2): the other lane's queue read from the END, the first plain task nobody has claimed whose
 * requirements are met. Closes, gates (phase hardening), briefs and process items stay with their own lane.
 */
function fallbackItem(
  state: ParallelState,
  laneId: string,
  ctx: {
    phasesMd: string;
    phaseFiles: ReadonlyMap<string, string>;
    queuedBriefs: readonly string[];
    done: readonly string[];
  },
): { item: string; from: string } | null {
  for (const [other, queue] of state.queues) {
    if (other === laneId) continue;
    for (const raw of [...queue].reverse()) {
      const item = parseItem(raw);
      if (item.kind !== "task") continue;
      if (isDone(item, ctx.phasesMd, ctx.done)) continue;
      if (state.claims.some((c) => c.item === raw)) continue;
      if (isHardening(ctx.phasesMd, raw)) continue;
      if (unmet(item, ctx).length === 0) return { item: raw, from: other };
    }
  }
  return null;
}

const isHardening = (phasesMd: string, id: string): boolean =>
  phaseTasks(phasesMd).some((t) => t.id === id && HARDENING.test(t.title));

// ---------------------------------------------------------------------------------------------------------------
// Merge Steward findings
// ---------------------------------------------------------------------------------------------------------------

export type Level = "ok" | "warn" | "block";
export type Finding = { level: Level; what: string; action: string };

/** Files only one lane may change at a time (plan §5): a change needs a lock row in PARALLEL.md. */
export const LOCK_REQUIRED: readonly RegExp[] = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^CLAUDE\.md$/,
  /^AGENTS\.md$/,
  /^src\/app\/layout\.tsx$/,
  /^src\/app\/globals\.css$/,
  /^src\/styles\/molten\.css$/,
  /^src\/proxy\.ts$/,
  /^next\.config\.ts$/,
  /^playwright\.config\.ts$/,
  /^tests\/e2e\/fixtures\//,
  /-snapshots\//,
  /^\.github\/workflows\//,
  /^eslint\.config\.mjs$/,
  /^\.prettierrc\.json$/,
  /^tsconfig\.json$/,
];

/** Shared files both lanes append to: conflicts there are mechanical (plan §5), reported for awareness. */
export const HOT: readonly RegExp[] = [
  /^drizzle\/meta\//,
  /^src\/server\/emails\/(?:registry|ids)\.ts$/,
  /^src\/server\/jobs\/registry\.ts$/,
  /^src\/worker\/index\.ts$/,
  /^src\/server\/db\/seed\.ts$/,
  /^src\/server\/jobs\/reencrypt\.ts$/,
  /^progress\/MAP\.md$/,
];

export const needsLock = (file: string): boolean => LOCK_REQUIRED.some((re) => re.test(file));
export const isHot = (file: string): boolean => HOT.some((re) => re.test(file));

const lockCovers = (lock: string, file: string): boolean =>
  lock.endsWith("/") ? file.startsWith(lock) : lock === file;

export const migrationFiles = (files: readonly string[]): string[] =>
  files.filter((f) => /^drizzle\/\d{4}_[\w-]+\.sql$/.test(f));

export const migrationNo = (file: string): string => /drizzle\/(\d{4})_/.exec(file)?.[1] ?? "";

/** IDs (C-, KI-, H-, T-) in `text`. */
export function idsIn(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/\b(C|KI|H|T)-(\d+)\b/g)].map((m) => `${m[1] ?? ""}-${m[2] ?? ""}`),
  );
}

export function inRanges(id: string, ranges: readonly IdRange[]): boolean {
  const [prefix, n] = [id.split("-")[0] ?? "", Number(id.split("-")[1])];
  const own = ranges.filter((r) => r.prefix === prefix);
  return own.length === 0 || own.some((r) => n >= r.from && n <= r.to);
}

export type StewardFacts = {
  me: Lane;
  state: ParallelState;
  myBranch: string | null; // null when on main
  myFiles: string[]; // changed vs merge-base with origin/main
  behindMain: number; // origin/main commits not in my branch that change code (docs/progress-only ones excluded)
  conflictsWithMain: string[] | null; // merge-tree; null = unknown
  others: {
    lane: string;
    item: string;
    branch: string;
    exists: boolean;
    files: string[];
    conflictsWithMine: string[] | null;
    lastCommitHoursAgo: number | null;
  }[];
  mainMigrations: string[]; // drizzle/NNNN_*.sql on origin/main
  newIds: string[]; // IDs in my tree's progress/docs files that origin/main doesn't have
  mainCi: "green" | "red" | "running" | "unknown";
  landing: boolean; // --land: judge landing readiness too
};

/** True when a slot/marker value ("<item> by <developer> since …") names this lane's developer or match. */
export const heldBy = (value: string, me: Lane): boolean =>
  value.toLowerCase().includes(me.developer.toLowerCase()) ||
  value.toLowerCase().includes(me.match.toLowerCase());

/**
 * A demo freeze (`pnpm parallel demo start`, PX-03): "frozen by <dev> since <time> — DEMO (green main <sha>): <why>".
 * Literal regexes only (Semgrep).
 */
export const isDemo = (staging: string): boolean =>
  /^frozen\b/i.test(staging) && /— DEMO\b/.test(staging);

const heldByOther = (value: string, me: Lane, freeWord: string): boolean =>
  value.toLowerCase() !== freeWord && !heldBy(value, me);

export function stewardFindings(f: StewardFacts): Finding[] {
  const out: Finding[] = [];
  const { me, state } = f;

  // Main and staging, the landing slot.
  if (/^red/i.test(state.main)) {
    out.push({
      level: f.landing || !heldByOther(state.main, me, "green") ? "block" : "warn",
      what: `main is marked ${state.main}`,
      action: heldByOther(state.main, me, "green")
        ? "don't land until it's green again; keep working on your branch"
        : "fix main first, then `pnpm parallel main green`",
    });
  }
  if (f.mainCi === "red") {
    out.push({
      level: f.landing ? "block" : "warn",
      what: "the latest CI run on main is red",
      action:
        "whoever's landing caused it marks `pnpm parallel main red <why>` and fixes it; nobody else lands",
    });
  }
  if (isDemo(state.staging)) {
    // Both lanes, the demo-giver's included: a landing would start CI and, once the demo ends, a deploy.
    out.push({
      level: f.landing ? "block" : "warn",
      what: `DEMO on: staging ${state.staging}`,
      action:
        "push nothing to main; checkpoint to your wip branch and stop heavy jobs until the human says it's over (`pnpm parallel demo end`)",
    });
  } else if (/^frozen/i.test(state.staging) && heldByOther(state.staging, me, "open")) {
    out.push({
      level: f.landing ? "block" : "warn",
      what: `staging is ${state.staging}`,
      action: "don't land until it opens (a deploy would change staging mid-check); keep working",
    });
  }
  if (state.landing.toLowerCase() !== "free" && heldByOther(state.landing, me, "free")) {
    out.push({
      level: f.landing ? "block" : "ok",
      what: `landing slot: ${state.landing}`,
      action: "hold your main push until the slot is free; keep working",
    });
  }

  // My branch against main.
  if (f.myBranch) {
    if (f.conflictsWithMain && f.conflictsWithMain.length > 0) {
      out.push({
        level: "block",
        what: `${f.myBranch} conflicts with origin/main in ${f.conflictsWithMain.join(", ")}`,
        action:
          "merge-steward: rebase onto origin/main now and resolve (procedure in .claude/agents/merge-steward.md)",
      });
    } else if (f.behindMain > 0) {
      out.push({
        level: f.landing ? "block" : "warn",
        what: `${f.myBranch} is ${String(f.behindMain)} code commit(s) behind origin/main (no conflict)`,
        action: f.landing
          ? "rebase onto origin/main, push --force-with-lease, wait for green CI on the new HEAD, then land"
          : "rebase onto origin/main at the next quiet point (before any push that waits on CI)",
      });
    }
    const myMigrations = migrationFiles(f.myFiles).filter((m) => !f.mainMigrations.includes(m));
    const mainNumbers = new Set(f.mainMigrations.map(migrationNo));
    const clash = myMigrations.filter((m) => mainNumbers.has(migrationNo(m)));
    if (clash.length > 0) {
      out.push({
        level: "block",
        what: `migration number already used on main: ${clash.join(", ")}`,
        action:
          "rebase, then `pnpm parallel:migrations` (renumbers after main and regenerates), then `pnpm db:reset`",
      });
    }
    // Lock-required files.
    for (const file of f.myFiles.filter(needsLock)) {
      const lock = state.locks.find((l) => lockCovers(l.path, file));
      if (lock && lock.lane !== me.id) {
        out.push({
          level: "block",
          what: `${file} is locked by lane ${lock.lane} (${lock.item})`,
          action: "drop your change to it, or wait until that lane lands and unlocks it",
        });
      } else if (!lock) {
        out.push({
          level: "warn",
          what: `${file} needs a lock (only one lane at a time)`,
          action: `\`pnpm parallel lock ${file}\``,
        });
      }
    }
    // The other lane(s).
    for (const o of f.others) {
      if (!o.exists) continue;
      if (o.conflictsWithMine && o.conflictsWithMine.length > 0) {
        out.push({
          level: "warn",
          what: `${f.myBranch} and ${o.branch} (lane ${o.lane}, ${o.item}) change the same lines in ${o.conflictsWithMine.join(", ")}`,
          action:
            "whoever lands second rebases and resolves; if it's more than mechanical, agree the order now",
        });
      }
      const both = f.myFiles.filter((x) => o.files.includes(x));
      const hot = both.filter(isHot);
      if (hot.length > 0) {
        out.push({
          level: "ok",
          what: `both lanes touch shared files: ${hot.join(", ")}`,
          action: "expected (mechanical rebase after the other lands)",
        });
      }
      const theirMigrations = migrationFiles(o.files).filter((m) => !f.mainMigrations.includes(m));
      if (myMigrations.length > 0 && theirMigrations.length > 0) {
        out.push({
          level: "warn",
          what: `both lanes add migrations (${myMigrations.map(migrationNo).join(", ")} here, ${theirMigrations.map(migrationNo).join(", ")} on ${o.branch})`,
          action:
            "whoever lands second runs `pnpm parallel:migrations` after the rebase (never hand-edit the journal)",
        });
      }
    }
  }

  // Stale claims.
  for (const o of f.others) {
    if (o.lastCommitHoursAgo !== null && o.lastCommitHoursAgo > 24) {
      out.push({
        level: "warn",
        what: `lane ${o.lane}'s claim ${o.item} has had no push for ${String(Math.round(o.lastCommitHoursAgo))} h`,
        action: "stale: ask the human; never take it over without their say",
      });
    }
  }

  // My new IDs.
  const outside = f.newIds.filter((id) => !inRanges(id, me.ranges));
  if (outside.length > 0) {
    out.push({
      level: "warn",
      what: `new IDs outside lane ${me.id}'s ranges: ${outside.join(", ")}`,
      action: `renumber them into ${me.ranges.map((r) => `${r.prefix}-${String(r.from)}–${String(r.to)}`).join(", ")}`,
    });
  }
  return out;
}

export function verdict(findings: readonly Finding[]): "CLEAR" | "WARN" | "BLOCKED" {
  if (findings.some((x) => x.level === "block")) return "BLOCKED";
  if (findings.some((x) => x.level === "warn")) return "WARN";
  return "CLEAR";
}

/** The PROGRESS.md block of a lane: from `### Lane <id> ·` to the next `###`/`##` heading. */
export function laneBlock(progress: string, laneId: string): string {
  const lines = progress.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`### Lane ${laneId} ·`));
  if (at < 0) return "";
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith("### ") || l.startsWith("## "));
  return [lines[at] ?? "", ...(end < 0 ? rest : rest.slice(0, end))].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Keeping the local main in step (KI-304)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The folder of the worktree that has `main` checked out, from `git worktree list --porcelain`; null when none
 * does, or only one whose folder is gone (`prunable`: nothing there to keep in step).
 */
export function mainWorktree(porcelain: string): string | null {
  for (const block of porcelain.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim());
    if (!lines.includes("branch refs/heads/main")) continue;
    if (lines.some((l) => l.startsWith("prunable"))) continue;
    const at = lines.find((l) => l.startsWith("worktree "));
    if (at) return at.slice("worktree ".length);
  }
  return null;
}

export type MainSyncFacts = {
  onMain: boolean; // the current checkout is on main
  ff: boolean; // origin/main is a fast-forward of main
  worktree: string | null; // another worktree with main checked out
  worktreeState: "clean" | "dirty" | "unreadable"; // its tracked files (`git status` failing = unreadable)
};
export type MainSync =
  | { kind: "none" }
  | { kind: "merge-here" }
  | { kind: "update-ref" }
  | { kind: "skip-worktree"; path: string; why: "behind" | "dirty" | "unreadable" };

/**
 * How to bring the local main up to origin/main. Moving `refs/heads/main` under a worktree that has it checked out
 * leaves that worktree's index and files behind, so its `git status` shows the newer commits reverted as staged
 * changes (KI-304); fast-forwarding its files instead could move them under a job running there (a staging gate run
 * from `~/moz-main-B`, code review 8 Dec). So another worktree's main is never moved: the operator is told.
 */
export function planMainSync(f: MainSyncFacts): MainSync {
  if (!f.ff) return { kind: "none" };
  if (f.onMain) return { kind: "merge-here" };
  if (f.worktree === null) return { kind: "update-ref" };
  return {
    kind: "skip-worktree",
    path: f.worktree,
    why: f.worktreeState === "clean" ? "behind" : f.worktreeState,
  };
}
