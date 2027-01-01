import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LEDGER_TYPES } from "@/server/db/schema/ledger";

/**
 * P4-07 static test (COMPLIANCE §5, §1; plan docs/plans/p4-07.md §4, design check LOW 18): nothing in the game flow
 * costs money or points to play, and the leaderboard has no prizes. Over the game's code (screens, actions, service,
 * repository, jobs): no payment, billing, feedback or review module is imported; no ledger type but `bonus_game` is
 * named and no negative gold is written; and the reward path (the pay job) never reads the board or a rank.
 */

const ROOT = path.resolve(__dirname, "../../..");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return filesUnder(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const GAME_FILES = [
  ...filesUnder(path.join(ROOT, "src/features/game")),
  // P5-06 (COMPLIANCE row 4-06/5-01): the game's pages too.
  ...filesUnder(path.join(ROOT, "src/app/(customer)/(pages)/game")),
  path.join(ROOT, "src/server/services/game.ts"),
  path.join(ROOT, "src/server/repos/game.ts"),
  ...readdirSync(path.join(ROOT, "src/server/jobs"))
    .filter((f) => /^game-.*\.ts$/.test(f) && !f.endsWith(".test.ts"))
    .map((f) => path.join(ROOT, "src/server/jobs", f)),
];

const read = (f: string) => readFileSync(f, "utf8");
const rel = (f: string) => path.relative(ROOT, f);
const importsOf = (src: string): string[] =>
  [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");

/**
 * What the game's SQL writes or names that it must not: a `_game` migration as a whole, and in any other migration the
 * body of every function that touches a game table (a later migration can replace one under another name).
 */
export function gameSqlTakes(files: readonly (readonly [string, string])[]): string[] {
  const parts = files.flatMap(([f, sql]) =>
    /_game[_.]/.test(f)
      ? [[f, sql] as const]
      : [...sql.matchAll(/(\$\w*\$)([\s\S]*?)\1/g)]
          .map((m) => m[2] ?? "")
          .filter((body) => /\bgame_(sessions|profiles)\b/.test(body))
          .map((body) => [f, body] as const),
  );
  return parts.flatMap(([f, body]) =>
    [
      ...(/\b(insert\s+into|update)\s+(public\.)?"?ledger_entries\b/i.test(body)
        ? ["ledger write"]
        : []),
      ...(body.match(/\b\w*(billing|payment|invoice|checkout)\w*\b/gi) ?? []),
    ].map((h) => `${f}: ${h}`),
  );
}

describe("[P4-07] Stack the Gold is free to play and its board has no prizes", () => {
  it("[P4-07] covers the game's screens, actions, service, repository and both jobs", () => {
    const names = GAME_FILES.map(rel);
    for (const f of [
      "src/app/(customer)/(pages)/game/page.tsx",
      "src/app/(customer)/(pages)/game/leaderboard/page.tsx",
      "src/features/game/actions.ts",
      "src/server/services/game.ts",
      "src/server/repos/game.ts",
      "src/server/jobs/game-reward.ts",
      "src/server/jobs/game-flag.ts",
    ])
      expect(names).toContain(f);
  });

  it("[P4-07] imports no payment, billing, invoice, feedback or review module", () => {
    const bad = /billing|payment|invoice|stripe|checkout|feedback|review/i;
    const hits = GAME_FILES.flatMap((f) =>
      importsOf(read(f))
        .filter((i) => bad.test(i))
        .map((i) => `${rel(f)} → ${i}`),
    );
    expect(hits).toEqual([]);
  });

  it("[P4-07] names no ledger type but bonus_game and writes no negative gold", () => {
    const others = LEDGER_TYPES.filter((t) => t !== "bonus_game");
    const hits = GAME_FILES.flatMap((f) => {
      const src = read(f);
      return [
        ...others.filter((t) => src.includes(`"${t}"`) || src.includes(`'${t}'`)),
        ...(/points:\s*-/.test(src) ? ["negative points"] : []),
      ].map((h) => `${rel(f)}: ${h}`);
    });
    expect(hits).toEqual([]);
  });

  it("[P5-06] the game's SQL takes nothing: no ledger write, no payment, billing or invoice table", () => {
    const sql = readdirSync(path.join(ROOT, "drizzle"))
      .filter((f) => f.endsWith(".sql"))
      .map((f) => [f, read(path.join(ROOT, "drizzle", f)).replace(/--.*$/gm, "")] as const);
    expect(sql.map(([f]) => f)).toContain("0121_p4_07_game.sql");
    // Red first: a later migration that makes a game function take gold.
    const seeded = `CREATE FUNCTION play() RETURNS void AS $$ BEGIN INSERT INTO game_sessions DEFAULT VALUES; INSERT INTO public.ledger_entries (points) VALUES (-5); END $$ LANGUAGE plpgsql;`;
    expect(gameSqlTakes([["9999_later.sql", seeded]])).toEqual(["9999_later.sql: ledger write"]);
    expect(gameSqlTakes(sql)).toEqual([]);
  });

  it("[P4-07] the reward path never reads the board or a rank (the leaderboard has no prizes)", () => {
    const pay = read(path.join(ROOT, "src/server/jobs/game-reward.ts"));
    expect(pay).not.toMatch(/game_board|readGameBoard|loadGameBoard|\brank\b|weeklyRank/);
  });
});
