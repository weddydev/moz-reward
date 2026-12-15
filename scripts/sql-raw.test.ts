import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P5-07 step H3, SECURITY §4 item 2: SQL goes through Drizzle's `sql` tag or query builder, so every value is a bound
 * parameter. The two escape hatches that splice text into SQL, `sql.raw(…)` and postgres.js `.unsafe(…)`, stay in the
 * files reviewed for them (15 Dec 2026: schema index/check expressions, migration tooling, and runtime repos that
 * splice only module constants or a closed union of column names, never input). A new file using either fails here
 * until it is reviewed and added.
 */
const REVIEWED = [
  // Schema: index and check expressions built from constants at module load.
  "src/server/db/schema/announcements.ts",
  "src/server/db/schema/billing.ts",
  "src/server/db/schema/broadcasts.ts",
  "src/server/db/schema/core.ts",
  "src/server/db/schema/customer-admin.ts",
  "src/server/db/schema/data-complaints.ts",
  "src/server/db/schema/fraud.ts",
  "src/server/db/schema/game.ts",
  "src/server/db/schema/ledger.ts",
  "src/server/db/schema/listings.ts",
  "src/server/db/schema/moderation.ts",
  "src/server/db/schema/offer-claims.ts",
  "src/server/db/schema/offers.ts",
  "src/server/db/schema/referrals.ts",
  "src/server/db/schema/suggestions.ts",
  // Migration and local reset tooling (CLI only; role names from a fixed list, values as quoted literals).
  "src/server/db/migrate.ts",
  "src/server/db/reset.ts",
  // Runtime: constants (London zone, limits, a timestamp format) or a typed union / registry entry, never input.
  "src/server/jobs/reencrypt.ts",
  "src/server/repos/analytics.ts",
  "src/server/repos/audit-export.ts",
  "src/server/repos/feedback.ts",
  "src/server/repos/retention.ts",
  "src/server/repos/suggestions.ts",
].sort();

const RAW = /\bsql\.raw\(|\.unsafe\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name))
    .map((e) => path.relative(".", path.join(e.parentPath, e.name)).split(path.sep).join("/"));
}

describe("[P5-07] raw SQL stays in reviewed files (SECURITY §4)", () => {
  it("sql.raw and .unsafe appear only in the reviewed files", () => {
    const found = sourceFiles("src")
      .filter((f) => RAW.test(readFileSync(f, "utf8")))
      .sort();
    expect(found).toEqual(REVIEWED);
  });

  it("the guard sees both forms and ignores the safe tag", () => {
    expect(RAW.test("const x = sql.raw(`now()`);")).toBe(true);
    expect(RAW.test("await client.unsafe(text);")).toBe(true);
    expect(RAW.test("sql`select ${id}`")).toBe(false);
  });
});
