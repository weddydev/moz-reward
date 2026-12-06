import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSeedArgs, loadSeedRefusal } from "./load-seed-cli";

describe("[P2-16] load-seed CLI gate", () => {
  it("[P2-16] runs only on staging with LOAD_SEED_ALLOWED=1", () => {
    expect(loadSeedRefusal("staging", "1")).toBeNull();
    expect(loadSeedRefusal("production", "1")).toMatch(/not staging/);
    expect(loadSeedRefusal("test", "1")).toMatch(/not staging/);
    expect(loadSeedRefusal(undefined, "1")).toMatch(/unset/);
    expect(loadSeedRefusal("staging", undefined)).toMatch(/LOAD_SEED_ALLOWED/);
    expect(loadSeedRefusal("staging", "true")).toMatch(/LOAD_SEED_ALLOWED/);
    expect(loadSeedRefusal("staging", "0")).toMatch(/LOAD_SEED_ALLOWED/);
  });

  it("[P2-16] parses seed, remove and sessions; anything else is a usage error", () => {
    expect(loadSeedArgs(["seed"])).toEqual({ command: "seed" });
    expect(loadSeedArgs(["remove"])).toEqual({ command: "remove" });
    expect(loadSeedArgs(["sessions", "--out", "/tmp/t.json"])).toEqual({
      command: "sessions",
      out: "/tmp/t.json",
      customers: 1_000,
    });
    expect(loadSeedArgs(["sessions", "--customers", "5000", "--out", "/tmp/t.json"])).toMatchObject(
      {
        customers: 5_000,
      },
    );
    for (const bad of [
      [],
      ["seed", "--reset"],
      ["sessions"],
      ["sessions", "--out"],
      ["sessions", "--out", "/tmp/t", "--customers", "0"],
      ["sessions", "--out", "/tmp/t", "--customers", "5001"],
      ["sessions", "--out", "/tmp/t", "--customers", "1e3"],
      ["sessions", "--out", "/tmp/t", "--token", "x"],
      ["drop"],
    ]) {
      expect(loadSeedArgs(bad), bad.join(" ")).toHaveProperty("error");
    }
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sourceFiles(join(dir, e.name))
      : /\.(ts|tsx|mjs|js)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

/** An import or re-export of the session module (static, dynamic, require); a comment naming the file is fine. */
const IMPORTS_LOAD_SESSIONS =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'][^"']*load-sessions(?:\.[a-z]+)?["']/;

describe("[P2-16] load sessions stay CLI-only", () => {
  it("[P2-16] the import pattern catches every form", () => {
    const imports = IMPORTS_LOAD_SESSIONS;
    expect(imports.test('import { x } from "../../scripts/lib/load-sessions";')).toBe(true);
    expect(imports.test("export * from '@/../scripts/lib/load-sessions.ts';")).toBe(true);
    expect(imports.test('await import("../scripts/lib/load-sessions")')).toBe(true);
    expect(imports.test("// see scripts/lib/load-sessions.ts")).toBe(false);
  });

  it("[P2-16] nothing under src/ imports the session-minting module", () => {
    const importers = sourceFiles("src").filter((f) =>
      IMPORTS_LOAD_SESSIONS.test(readFileSync(f, "utf8")),
    );
    expect(importers).toEqual([]);
  });
});
