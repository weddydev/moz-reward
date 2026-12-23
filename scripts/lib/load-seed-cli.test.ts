import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { databasesAreLocal, lateUploadNote, loadSeedArgs, loadSeedRefusal } from "./load-seed-cli";

describe("[P5-14] load-seed remove's closing note", () => {
  it("[P5-14] warns that an upload link still open can leave a file behind, only when there were uploads", () => {
    expect(lateUploadNote(0)).toBe("");
    expect(lateUploadNote(2)).toMatch(/^; .*5 minutes.*incoming\/.*C-127/);
  });
});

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

  it("[P5-11] runs on a developer's own machine only when every database is there too", () => {
    const own = ["postgresql://a:b@localhost:5432/x", "postgresql://a:b@127.0.0.1:5432/x"];
    expect(loadSeedRefusal("local", "1", own)).toBeNull();
    expect(loadSeedRefusal("test", "1", own)).toBeNull();
    expect(loadSeedRefusal("local", undefined, own)).toMatch(/LOAD_SEED_ALLOWED/);
    // Never production, wherever its database is (a tunnel looks local).
    expect(loadSeedRefusal("production", "1", own)).toMatch(/not staging/);
    expect(loadSeedRefusal(undefined, "1", own)).toMatch(/unset/);
    for (const urls of [
      [],
      [undefined],
      ["nonsense"],
      ["postgresql://a:b@db.example:5432/x"],
      [...own, "postgresql://localhost:x@db.example/localhost"],
    ]) {
      expect(databasesAreLocal(urls)).toBe(false);
      expect(loadSeedRefusal("local", "1", urls)).toMatch(/not staging/);
    }
  });

  it("[P5-11] parses `remove --dry-run`", () => {
    expect(loadSeedArgs(["remove", "--dry-run"])).toEqual({ command: "remove", dryRun: true });
    expect(loadSeedArgs(["remove", "--force"])).toHaveProperty("error");
    expect(loadSeedArgs(["seed", "--dry-run"])).toHaveProperty("error");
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
      ["seed", "--fanout"],
      ["seed", "--fanout", "0"],
      ["seed", "--fanout", "10001"],
      ["seed", "--fanout", "1e4"],
      ["seed", "--fanout", "100;id"],
      ["seed", "--fanout", "100", "--fanout", "100"],
      ["fanout", "--members", "10"],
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

describe("[P3-14] load-seed CLI: the fan-out shop and timer (criterion 4)", () => {
  it("[P3-14] parses `seed --fanout 1-10000` and `fanout`; plain `seed` stays the launch tier", () => {
    expect(loadSeedArgs(["seed", "--fanout", "10000"])).toEqual({
      command: "seed",
      fanout: 10_000,
    });
    expect(loadSeedArgs(["seed", "--fanout", "1"])).toEqual({ command: "seed", fanout: 1 });
    expect(loadSeedArgs(["seed"])).not.toHaveProperty("fanout");
    expect(loadSeedArgs(["fanout"])).toEqual({ command: "fanout" });
  });

  it("[P3-14] parses `offers` (step K: the scan shop's load offers); it takes no argument", () => {
    expect(loadSeedArgs(["offers"])).toEqual({ command: "offers" });
    expect(loadSeedArgs(["offers", "5"])).toHaveProperty("error");
    expect(loadSeedArgs(["offers", "--count", "2"])).toHaveProperty("error");
  });
});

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

  it("[P3-14] nothing under src/ imports the fan-out timer (it acts as the fan-out shop's owner)", () => {
    const importsFanout =
      /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'][^"']*load-fanout(?:\.[a-z]+)?["']/;
    expect(importsFanout.test('import { x } from "../../scripts/lib/load-fanout";')).toBe(true);
    expect(importsFanout.test('await import("../scripts/lib/load-fanout.ts")')).toBe(true);
    const importers = sourceFiles("src").filter((f) => importsFanout.test(readFileSync(f, "utf8")));
    expect(importers).toEqual([]);
    // The owner scope is module-private: the one announcement send is the only path to it (security review L1).
    const fanout = readFileSync("scripts/lib/load-fanout.ts", "utf8");
    expect(fanout).toMatch(/\nfunction fanoutOwnerScope\(\): ShopScope/);
    expect(fanout).not.toMatch(/export[^\n]*fanoutOwnerScope/);
    expect(fanout.match(/fanoutOwnerScope\(\)/g)).toHaveLength(2);
  });

  it("[P3-14] nothing under src/ imports the load offers module; its owner scope is module-private, one caller", () => {
    const importsOffers =
      /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'][^"']*load-offers(?:\.[a-z]+)?["']/;
    expect(importsOffers.test('import { x } from "../../scripts/lib/load-offers";')).toBe(true);
    const importers = sourceFiles("src").filter((f) => importsOffers.test(readFileSync(f, "utf8")));
    expect(importers).toEqual([]);
    // Security design check 9 Dec: no argument, not exported, `sendLoadOffers` its only caller.
    const offers = readFileSync("scripts/lib/load-offers.ts", "utf8");
    expect(offers).toMatch(/\nfunction loadOffersOwnerScope\(\): ShopScope/);
    expect(offers).not.toMatch(/export[^\n]*loadOffersOwnerScope/);
    expect(offers.match(/loadOffersOwnerScope\(\)/g)).toHaveLength(2);
  });
});
