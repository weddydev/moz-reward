import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changedSince,
  LAST_PHASE_GATE,
  listedAt,
  listedModules,
  modulesToMutate,
  OTHER_TESTS,
  skippedNote,
  unscored,
} from "./mutation-scope";
import strykerConfig from "../../stryker.config.mjs";
import vitestUnit from "../../vitest.unit.config.mjs";

const always = (): boolean => true;
const LIST = ["src/lib/a.ts", "src/lib/b.ts", "src/lib/c.ts"];

describe("[P5-14] which rules modules the mutation step runs", () => {
  it("[P5-14] only listed modules whose code or own unit test changed, in the list's order", () => {
    const changed = ["src/lib/c.test.ts", "src/lib/a.ts", "src/lib/other.ts", "src/lib/b.tsx"];
    expect(modulesToMutate(LIST, changed, LIST, always)).toEqual(["src/lib/a.ts", "src/lib/c.ts"]);
    expect(modulesToMutate(LIST, [], LIST, always)).toEqual([]);
  });

  it("[P5-14] a module that joined the list after the gate runs, though its code is older", () => {
    expect(modulesToMutate(LIST, [], ["src/lib/a.ts", "src/lib/c.ts"], always)).toEqual([
      "src/lib/b.ts",
    ]);
  });

  it("[P5-14] a module tested in another module's file runs when that file changed", () => {
    const list = ["src/lib/moderation/matcher.ts", "src/lib/moderation/normalise.ts"];
    const changed = ["src/lib/moderation/matcher.test.ts"];
    expect(modulesToMutate(list, changed, list, always)).toEqual(list);
  });

  it("[P5-14] the modules left out are named", () => {
    expect(skippedNote(LIST, ["src/lib/b.ts"])).toBe(
      "[mutation] skipped, unchanged: src/lib/a.ts, src/lib/c.ts",
    );
    expect(skippedNote(LIST, LIST)).toBeNull();
  });

  it("[P5-14] a listed module that isn't there is an error, changed or not", () => {
    const exists = (f: string): boolean => f !== "src/lib/b.ts";
    expect(() => modulesToMutate(LIST, ["src/lib/a.ts"], LIST, exists)).toThrow(/src\/lib\/b\.ts/);
    expect(() => modulesToMutate([], [], [], always)).toThrow(/no rules modules/);
  });

  it("[P5-14] a module the report has no mutants for is named, so a run can't pass without it", () => {
    const files = { "src/lib/a.ts": { mutants: [{}] }, "src/lib/b.ts": { mutants: [] } };
    expect(unscored(LIST, files)).toEqual(["src/lib/b.ts", "src/lib/c.ts"]);
    expect(unscored(["src/lib/a.ts"], files)).toEqual([]);
  });
});

describe("[P5-14] what changed since the last passed phase gate comes from git", () => {
  const dirs: string[] = [];
  // A Git hook sets these to the real repository, and the tests would then commit there.
  beforeEach(() => {
    for (const name of ["DIR", "WORK_TREE", "INDEX_FILE", "OBJECT_DIRECTORY", "COMMON_DIR"])
      vi.stubEnv(`GIT_${name}`, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const repo = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mutation-scope-"));
    dirs.push(dir);
    const git = (...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const write = (file: string, text: string): void => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    };
    const commit = (): string => {
      git("add", "-A");
      git("commit", "-q", "--no-gpg-sign", "-m", "x");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    return { dir, git, write, commit };
  };

  it("[P5-14] committed, uncommitted and moved files count; untouched ones don't", () => {
    const r = repo();
    for (const f of ["a", "b", "c", "old"]) r.write(`${f}.ts`, `export const ${f} = 1;\n`);
    const base = r.commit();
    r.write("a.ts", "export const a = 2;\n");
    r.git("mv", "old.ts", "new.ts");
    r.commit();
    r.write("b.ts", "export const b = 2;\n");
    expect(changedSince(base, r.dir).sort()).toEqual(["a.ts", "b.ts", "new.ts", "old.ts"]);
  });

  it("[P5-14] the list as it was at a commit: its entries, not what a comment names", () => {
    const r = repo();
    r.write(
      "stryker.config.mjs",
      'const c = {\n  mutate: [\n    "src/a.ts",\n    // "src/gone.ts",\n    "src/b.ts",\n  ],\n};\nexport default c;\n',
    );
    const base = r.commit();
    r.write("stryker.config.mjs", "export default {};\n");
    r.commit();
    expect(listedAt(base, r.dir)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(() => listedAt("HEAD", r.dir)).toThrow(/no rules modules/);
  });

  it("[P5-14] a commit that isn't in this history is an error, never an empty list", () => {
    const r = repo();
    r.write("a.ts", "1\n");
    const first = r.commit();
    r.git("checkout", "-q", "--orphan", "other");
    r.write("a.ts", "2\n");
    r.commit();
    expect(() => changedSince(first, r.dir)).toThrow(/not in this history/);
    expect(() => changedSince("0".repeat(40), r.dir)).toThrow(/not in this history/);
  });
});

describe("[P5-14] the gate's own settings", () => {
  it("[P5-14] every listed module exists, each once, and the last gate is a full commit id", () => {
    expect(new Set(strykerConfig.mutate).size).toBe(strykerConfig.mutate.length);
    expect(() => modulesToMutate(strykerConfig.mutate, [], [])).not.toThrow();
    expect(LAST_PHASE_GATE.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("[P5-14] every listed module has a unit test the scope knows, its own or the one named for it", () => {
    const tests = (f: string): readonly string[] =>
      OTHER_TESTS[f] ?? [f.replace(/\.ts$/, ".test.ts")];
    expect(strykerConfig.mutate.flatMap(tests).filter((t) => !existsSync(t))).toEqual([]);
  });

  it("[P5-14] the list is read from the file's text as the run reads it", () => {
    expect(listedModules(readFileSync("stryker.config.mjs", "utf8"))).toEqual(strykerConfig.mutate);
  });

  it("[P5-14] the run uses the unit tests only, and the threshold is 80", () => {
    expect(strykerConfig.vitest.configFile).toBe("vitest.unit.config.mts");
    expect(vitestUnit.test.projects.map((p) => p.test.name)).toEqual(["unit"]);
    expect(strykerConfig.thresholds.break).toBe(80);
  });
});
