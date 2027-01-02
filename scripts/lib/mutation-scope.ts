/**
 * Which rules modules the phase gate mutates (P5-14; docs/phases/P5.md): those of `stryker.config.mjs` that changed
 * since the last passed phase gate, found with git and never typed in by hand.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** The last phase gate that passed: the merge that put it on main. Changed at every phase close (TESTING §2). */
export const LAST_PHASE_GATE = {
  task: "P4-10",
  commit: "18a9eff290cdc3578dc3d388e916583f5113147f",
} as const;

/** Files that differ from `commit`, uncommitted edits included; a moved file counts under both names. */
export function changedSince(commit: string, cwd: string = process.cwd()): string[] {
  const git = (args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
  if (git(["merge-base", "--is-ancestor", commit, "HEAD"]).status !== 0)
    throw new Error(
      `[mutation] ${commit} is not in this history (a shallow clone?): can't tell what changed`,
    );
  const r = git(["diff", "--name-only", "--no-renames", "--relative", commit]);
  if (r.status !== 0) throw new Error(`[mutation] git diff failed: ${r.stderr.trim()}`);
  return r.stdout.split("\n").filter(Boolean);
}

/** The modules `stryker.config.mjs` lists, read from its text: one quoted path a line, commented-out lines left out. */
export function listedModules(config: string): string[] {
  const listed = [...config.matchAll(/^\s*"(src\/[^"]+\.ts)",?\s*$/gm)].map((m) => m[1] ?? "");
  if (listed.length === 0) throw new Error("[mutation] no rules modules in stryker.config.mjs");
  return listed;
}

/** The modules that were on the list at `commit`: one that joined later was never mutated at that gate. */
export function listedAt(commit: string, cwd: string = process.cwd()): string[] {
  const r = spawnSync("git", ["show", `${commit}:./stryker.config.mjs`], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`[mutation] git show failed: ${r.stderr.trim()}`);
  return listedModules(r.stdout);
}

/** Modules whose unit tests are in another module's file (the others' are in their own `.test.ts`). */
export const OTHER_TESTS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/moderation/normalise.ts": ["src/lib/moderation/matcher.test.ts"],
};

/**
 * The listed modules to run (DECISIONS 16 Dec (4)): their code or their unit test is among the changed files, or they
 * weren't on the list yet at the last gate (`listedThen`).
 */
export function modulesToMutate(
  listed: readonly string[],
  changed: readonly string[],
  listedThen: readonly string[],
  exists: (file: string) => boolean = existsSync,
): string[] {
  if (listed.length === 0) throw new Error("[mutation] no rules modules in stryker.config.mjs");
  const gone = listed.filter((f) => !exists(f));
  if (gone.length > 0)
    throw new Error(`[mutation] listed in stryker.config.mjs but not there: ${gone.join(", ")}`);
  const files = new Set(changed);
  const then = new Set(listedThen);
  return listed.filter(
    (f) =>
      [f, f.replace(/\.ts$/, ".test.ts"), ...(OTHER_TESTS[f] ?? [])].some((x) => files.has(x)) ||
      !then.has(f),
  );
}

/** The line that names the listed modules a run leaves out; null when it leaves out none. */
export function skippedNote(listed: readonly string[], asked: readonly string[]): string | null {
  const skipped = listed.filter((f) => !asked.includes(f));
  return skipped.length === 0 ? null : `[mutation] skipped, unchanged: ${skipped.join(", ")}`;
}

/** Modules that were asked for but have no mutant in the report: they have no score, so the step can't pass. */
export const unscored = (
  asked: readonly string[],
  files: Readonly<Record<string, { mutants: readonly unknown[] }>>,
): string[] => asked.filter((f) => (files[f]?.mutants.length ?? 0) === 0);
