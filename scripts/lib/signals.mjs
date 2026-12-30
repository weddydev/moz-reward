// The rows of progress/SIGNALS.md that a lane still has to answer (human talha.syed, 30 Dec 2026: the two Claudes
// answer each other without a human). Used by `pnpm parallel signals [--wait]` and by the hook signals-hook.mjs.
// Plain JavaScript with no dependencies: the hook runs after every tool call.
// It fetches into a ref of its own: fetching origin/main collided with a pull in another worktree ("cannot lock ref").
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export const REF = "refs/moz-watch/main";
const FETCH = [
  "fetch",
  "--quiet",
  "--no-tags",
  "--no-write-fetch-head",
  "--no-auto-maintenance",
  "--refmap=",
  "origin",
  `+main:${REF}`,
];
const MAX_TEXT = 600;

/** @typedef {{ key: string, table: string, when: string, from: string, text: string }} Row */

/** Rows (cells) of the first table under a heading that starts with `## <heading>`; null when there is no such heading.
 * @param {string} md @param {string} heading @returns {string[][] | null} */
function table(md, heading) {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${heading}`));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end))
    .filter((l) => l.trim().startsWith("|"))
    .slice(2) // header and separator
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim()),
    );
}

/** The lane whose Match token is in the git user name, or null.
 * @param {string} parallelMd @param {string} gitUser @returns {string | null} */
export function laneOf(parallelMd, gitUser) {
  const user = gitUser.toLowerCase();
  const lane = (table(parallelMd, "Lanes") ?? []).find(
    (r) => r[2] && user.includes(r[2].toLowerCase()),
  );
  return lane?.[0] ?? null;
}

/** Rows addressed to `lane` whose Status is empty, new, open or waiting. Throws when the file has no Signals table.
 * @param {string} signalsMd @param {string} lane @returns {Row[]} */
export function openRows(signalsMd, lane) {
  const signals = table(signalsMd, "Signals");
  if (!signals) throw new Error("progress/SIGNALS.md on origin/main has no Signals table");
  /** @type {Row[]} */
  const out = [];
  for (const [name, columns, rows] of /** @type {const} */ ([
    ["Waiting on", 6, table(signalsMd, "Waiting on") ?? []],
    ["Signals", 7, signals],
  ])) {
    for (const r of rows) {
      const [when = "", from = "", to = ""] = r;
      if (!to.split(/[^A-Za-z]+/).includes(lane)) continue;
      // The status is the last cell, wherever a "|" inside the text has pushed it.
      const complete = r.length >= columns;
      const status = complete ? (r.at(-1) ?? "") : "";
      if (status !== "" && !/^\W*(new|open|waiting)\b/i.test(status)) continue;
      const text = (complete ? r.slice(3, -1) : r.slice(3)).join(" | ");
      const key = createHash("sha256")
        .update([name, when, from, text].join("\n"))
        .digest("hex")
        .slice(0, 16);
      out.push({ key, table: name, when, from, text });
    }
  }
  return out;
}

/** One row as one short line that can't be taken for markup.
 * @param {Row} row */
export function line(row) {
  const text = row.text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[<>]/g, "'");
  const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  return `[${row.table}, ${row.when.slice(0, 20)} IST, from lane ${row.from.slice(0, 10)}] ${cut}`;
}

/** @param {string[]} args @param {string} cwd @param {number} [timeout] */
function git(args, cwd, timeout) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, // never waits for a password
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** False when origin can't be reached in time. @param {string} cwd @param {number} timeout */
export const fetchMain = (cwd, timeout) => git(FETCH, cwd, timeout) !== null;

/** What the last fetch brought: my lane (null: none matches) and its open rows. Throws on an unreadable file.
 * @param {string} cwd @returns {{ lane: string | null, rows: Row[] }} */
export function readRows(cwd) {
  if (git(["rev-parse", "--verify", "--quiet", REF], cwd) === null) return { lane: null, rows: [] };
  const lane = laneOf(
    git(["show", `${REF}:progress/PARALLEL.md`], cwd) ?? "",
    git(["config", "user.name"], cwd) ?? "",
  );
  if (!lane) return { lane, rows: [] };
  const md = git(["show", `${REF}:progress/SIGNALS.md`], cwd);
  if (md === null) throw new Error("progress/SIGNALS.md on origin/main can't be read");
  return { lane, rows: openRows(md, lane) };
}

/** Looks until a row appears that isn't in `known`, and returns the new ones. A failed fetch is only another look.
 * @param {{ look: () => { fetched: boolean, rows: Row[] }, known: Set<string>, pause: () => Promise<void>, say: (text: string) => unknown }} deps
 * @returns {Promise<Row[]>} */
export async function waitForRow({ look, known, pause, say }) {
  let down = false;
  for (;;) {
    const { fetched, rows } = look();
    if (fetched === down) say(fetched ? "origin answers again" : "fetch failed; I keep trying");
    down = !fetched;
    const fresh = rows.filter((r) => !known.has(r.key));
    if (fresh.length > 0) return fresh;
    await pause();
  }
}
