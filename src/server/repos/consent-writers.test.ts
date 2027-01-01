import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P5-14 (FOLLOWUPS 34): a marketing consent row must say what the membership says. The database checks a changed
 * `marketing_opt_in` for its consent row (0020), not a consent row for its change; `recordConsentChange` does that
 * half. So every writer of the table is named here, and a new one goes through `recordConsentChange`.
 *
 * One writer this search can't see: the shop-move import (`src/server/repos/shop-move-import.ts`) takes its table names
 * from the move plan, `marketing_consents` among them. It runs as its own role, from the host only.
 */
const WRITERS: Readonly<Record<string, string>> = {
  "src/server/repos/consents.ts": "recordConsentChange: compares with the membership first",
  "src/server/db/demo-engagement.ts": "demo seed: the membership is made with the same answer",
  "src/server/db/load-seed.ts": "load test seed: synthetic accounts",
  "src/server/testing/factories.ts": "test factories",
};

const WRITE =
  /insert\(\s*marketingConsents\s*\)|INSERT INTO\s+(?:public\.)?"?marketing_consents\b/i;

describe("[P5-14] marketing consent writers", () => {
  it("only the named files write marketing_consents", () => {
    const found = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .map((f) => join("src", f).replaceAll("\\", "/"))
      .filter((f) => WRITE.test(readFileSync(f, "utf8")))
      .sort();
    expect(found).toEqual(Object.keys(WRITERS).sort());
  });
});
