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

/** The listed modules whose code, or whose own unit test, is among the changed files (DECISIONS 16 Dec (4)). */
export function modulesToMutate(
  listed: readonly string[],
  changed: readonly string[],
  exists: (file: string) => boolean = existsSync,
): string[] {
  if (listed.length === 0) throw new Error("[mutation] no rules modules in stryker.config.mjs");
  const gone = listed.filter((f) => !exists(f));
  if (gone.length > 0)
    throw new Error(`[mutation] listed in stryker.config.mjs but not there: ${gone.join(", ")}`);
  const files = new Set(changed);
  return listed.filter((f) => files.has(f) || files.has(f.replace(/\.ts$/, ".test.ts")));
}

/** Modules that were asked for but have no mutant in the report: they have no score, so the step can't pass. */
export const unscored = (
  asked: readonly string[],
  files: Readonly<Record<string, { mutants: readonly unknown[] }>>,
): string[] => asked.filter((f) => (files[f]?.mutants.length ?? 0) === 0);
