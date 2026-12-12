/**
 * `pnpm parallel:migrations` — renumber this branch's migrations after origin/main (PX-01, KI-144).
 *
 * In parallel mode both lanes may add a migration; whoever lands second has entries numbered and timed behind
 * main's newest one, and Drizzle skips an entry older than the last one applied (check-migrations' journal rule
 * fails on it). Run this after rebasing onto origin/main, with a clean tree:
 *   1. finds this branch's own journal entries (tags origin/main's journal doesn't have) and keeps their SQL;
 *   2. resets drizzle/meta to origin/main's and deletes the branch's own .sql and snapshot files;
 *   3. for each own migration in order, `drizzle-kit generate --name <name>` (or `--custom` when the schema has no
 *      further change), which writes the next number, a fresh `when`, a snapshot chained to main's; then puts the
 *      kept SQL back into the new file, so the database effect is exactly what was reviewed;
 *   4. renames the branch's own `drizzle/concurrent/<nnnn>_*.sql` files (main's are never touched) to the new
 *      number of the migration they belong to (P4-A close; the merge-steward did this by hand on 11 Dec).
 * Then: `pnpm db:reset` (the local DB applied the old numbers), `pnpm lint`, commit, push, fresh CI.
 * drizzle-kit may ask an interactive question (a column rename): it then stops and says to run it by hand.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDirectRun } from "../src/lib/is-direct-run";
import type { JournalEntry } from "./check-migrations";

/** The branch's own entries: tags the base (main) journal doesn't have, in journal order. */
export function ownEntries(
  base: readonly JournalEntry[],
  head: readonly JournalEntry[],
): JournalEntry[] {
  const known = new Set(base.map((e) => e.tag));
  return head.filter((e) => !known.has(e.tag));
}

/** True when the own entries already follow main: next numbers, contiguous, newer `when`. */
export function alreadyAfter(
  base: readonly JournalEntry[],
  head: readonly JournalEntry[],
): boolean {
  const own = ownEntries(base, head);
  const last = base.at(-1);
  if (!last) return true;
  const baseTagsInHead = head.slice(0, base.length).map((e) => e.tag);
  if (baseTagsInHead.join() !== base.map((e) => e.tag).join()) return false;
  let prevWhen = last.when;
  return own.every((e, i) => {
    const ok = e.idx === base.length + i && e.when > prevWhen;
    prevWhen = e.when;
    return ok;
  });
}

/**
 * The branch's own migrations, oldest first: journal entries main lacks, plus "orphan" .sql files main lacks that
 * no journal entry names (a rebase conflict in drizzle/meta resolved by taking main's copy wholesale, the
 * documented way: `git checkout --ours drizzle/meta/`).
 */
export function ownMigrations(
  base: readonly JournalEntry[],
  head: readonly JournalEntry[],
  baseSql: readonly string[],
  headSql: readonly string[],
): string[] {
  const fromJournal = ownEntries(base, head).map((e) => e.tag);
  const named = new Set([...base, ...head].map((e) => e.tag));
  const orphans = headSql
    .filter((f) => !baseSql.includes(f))
    .map((f) => f.replace(/\.sql$/, ""))
    .filter((t) => !named.has(t));
  return [...new Set([...fromJournal, ...orphans])].sort();
}

/**
 * The branch's own `drizzle/concurrent/` files to rename after its migrations were renumbered: a file main lacks
 * whose number is an old own migration's takes that migration's new number. All read from the old numbers in one
 * pass, so 0127 → 0128 and 0128 → 0129 don't chain. Files main has, and numbers no own migration had, stay.
 */
export function concurrentRenames(
  moved: readonly { oldTag: string; newTag: string }[],
  baseConcurrent: readonly string[],
  headConcurrent: readonly string[],
): { from: string; to: string }[] {
  const num = (tag: string): string => tag.slice(0, 4);
  const newNumber = new Map(moved.map((m) => [num(m.oldTag), num(m.newTag)]));
  return headConcurrent
    .filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f) && !baseConcurrent.includes(f))
    .flatMap((f) => {
      const to = newNumber.get(num(f));
      return to && to !== num(f) ? [{ from: f, to: `${to}${f.slice(4)}` }] : [];
    })
    .sort((a, b) => a.from.localeCompare(b.from));
}

/** `0057_p2_12_admin_shops` → `p2_12_admin_shops`. */
export const nameOf = (tag: string): string => tag.replace(/^\d{4}_/, "");

const DIR = "drizzle";
const JOURNAL = path.join(DIR, "meta", "_journal.json");

function sh(cmd: string, args: string[], input?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : "pipe",
  });
  return { code: r.status ?? 1, out: r.stdout.trim(), err: r.stderr.trim() };
}

const journalAt = (text: string): JournalEntry[] =>
  (JSON.parse(text) as { entries: JournalEntry[] }).entries;

function main(argv: string[]): void {
  // --base <ref>: the branch to renumber after (default origin/main; another ref only for rehearsals and tests).
  const at = argv.indexOf("--base");
  const BASE = at >= 0 ? (argv[at + 1] ?? "origin/main") : "origin/main";
  if (sh("git", ["status", "--porcelain"]).out)
    throw new Error("commit or stash your changes first (clean tree needed)");
  const branch = sh("git", ["branch", "--show-current"]).out;
  if (!branch || branch === "main")
    throw new Error("run this on your task's wip/ branch, not main");
  const baseText = sh("git", ["show", `${BASE}:drizzle/meta/_journal.json`]);
  if (baseText.code !== 0)
    throw new Error("can't read origin/main's journal (git fetch origin first)");
  if (sh("git", ["merge-base", "--is-ancestor", BASE, "HEAD"]).code !== 0) {
    throw new Error(`rebase onto ${BASE} first (git rebase ${BASE}), then run this again`);
  }
  const base = journalAt(baseText.out);
  const head = journalAt(readFileSync(JOURNAL, "utf8"));
  const sqlIn = (names: string[]) =>
    names.map((f) => path.basename(f)).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f));
  const baseSql = sqlIn(sh("git", ["ls-tree", "--name-only", BASE, "drizzle/"]).out.split("\n"));
  const own = ownMigrations(base, head, baseSql, sqlIn(readdirSync(DIR)));
  if (own.length === 0) {
    process.stdout.write("[parallel:migrations] this branch adds no migration: nothing to do\n");
    return;
  }
  if (own.length === ownEntries(base, head).length && alreadyAfter(base, head)) {
    process.stdout.write(
      `[parallel:migrations] already after main (${own.join(", ")}): nothing to do\n`,
    );
    return;
  }
  const kept = own.map((tag) => ({
    name: nameOf(tag),
    oldTag: tag,
    sql: readFileSync(path.join(DIR, `${tag}.sql`), "utf8"),
  }));

  // Back to main's meta; drop the branch's own files.
  for (const tag of own) rmSync(path.join(DIR, `${tag}.sql`), { force: true });
  const mainMeta = new Set(
    sh("git", ["ls-tree", "--name-only", BASE, "drizzle/meta/"]).out.split("\n"),
  );
  for (const f of readdirSync(path.join(DIR, "meta"))) {
    const rel = `drizzle/meta/${f}`;
    if (!mainMeta.has(rel)) rmSync(path.join(DIR, "meta", f), { force: true });
  }
  if (sh("git", ["checkout", BASE, "--", "drizzle/meta"]).code !== 0)
    throw new Error(`couldn't restore drizzle/meta from ${BASE}`);

  const moved: { oldTag: string; newTag: string }[] = [];
  for (const k of kept) {
    const before = journalAt(readFileSync(JOURNAL, "utf8")).length;
    let r = sh("pnpm", ["exec", "drizzle-kit", "generate", `--name=${k.name}`]);
    let after = journalAt(readFileSync(JOURNAL, "utf8"));
    if (after.length === before) {
      r = sh("pnpm", ["exec", "drizzle-kit", "generate", "--custom", `--name=${k.name}`]);
      after = journalAt(readFileSync(JOURNAL, "utf8"));
    }
    const added = after.at(-1);
    if (after.length !== before + 1 || !added) {
      throw new Error(
        `drizzle-kit didn't create ${k.name} (it may be asking a question; run \`pnpm exec drizzle-kit generate --name=${k.name}\` by hand, then put the old SQL back from git: ${k.oldTag}.sql):\n${r.err || r.out}`,
      );
    }
    const file = path.join(DIR, `${added.tag}.sql`);
    if (!existsSync(file)) throw new Error(`expected ${file}`);
    writeFileSync(file, k.sql);
    moved.push({ oldTag: k.oldTag, newTag: added.tag });
  }
  const concurrentDir = path.join(DIR, "concurrent");
  const baseConcurrent = sh("git", ["ls-tree", "--name-only", BASE, `${concurrentDir}/`])
    .out.split("\n")
    .map((f) => path.basename(f));
  const renames = existsSync(concurrentDir)
    ? concurrentRenames(moved, baseConcurrent, readdirSync(concurrentDir))
    : [];
  // Two steps (via a temporary name), so a new name never lands on a file still waiting to move.
  for (const r of renames)
    renameSync(path.join(concurrentDir, r.from), path.join(concurrentDir, `${r.from}.moving`));
  for (const r of renames)
    renameSync(path.join(concurrentDir, `${r.from}.moving`), path.join(concurrentDir, r.to));
  process.stdout.write(
    `[parallel:migrations] renumbered after main: ${moved.map((m) => `${m.oldTag} → ${m.newTag}`).join(", ")}\n` +
      (renames.length
        ? `[parallel:migrations] concurrent: ${renames.map((r) => `${r.from} → ${r.to}`).join(", ")}\n`
        : "") +
      "[parallel:migrations] next: pnpm db:reset · pnpm lint · commit (chore(<task>): renumber migrations after main) · push --force-with-lease · fresh CI\n",
  );
}

if (isDirectRun(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`[parallel:migrations] ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
}
