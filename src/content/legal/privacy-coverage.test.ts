import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findLegalPage } from ".";
import { parseCoverage } from "./privacy-coverage";
import { legalPageText } from "./text";

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** ROPA row ids (`| 1 |`, `| 34a |`) of the three processing tables. */
function ropaRowIds(): string[] {
  return [...read("docs/compliance/ROPA.md").matchAll(/^\| (\d+[a-z]?) \|/gm)].map(
    (m) => m[1] ?? "",
  );
}

/** The tables ARCHITECTURE §4 names in bold (`**users**`, `**shop_hours**`). */
function architectureTables(): string[] {
  const doc = read("docs/ARCHITECTURE.md");
  const start = doc.indexOf("## 4. Data model");
  const end = doc.indexOf("\nIndexes:", start);
  if (start < 0 || end < 0) throw new Error("ARCHITECTURE §4 not found");
  return [...doc.slice(start, end).matchAll(/\*\*([a-z_]+)\*\*/g)].map((m) => m[1] ?? "");
}

const coverage = parseCoverage(read("docs/compliance/PRIVACY_COVERAGE.md"));
const privacy = findLegalPage("privacy-policy");
const policyText = privacy ? legalPageText(privacy).toLowerCase() : "";

describe("[P5-05] Privacy Policy coverage (every ROPA row and ARCHITECTURE §4 table)", () => {
  it("reads the coverage table beside the ROPA", () => {
    expect(coverage.length).toBeGreaterThan(20);
    expect(ropaRowIds().length).toBeGreaterThanOrEqual(42);
    expect(architectureTables().length).toBeGreaterThanOrEqual(45);
  });

  it("every ROPA row is covered or excluded with a reason", () => {
    const sources = new Set(coverage.flatMap((row) => row.sources));
    const missing = ropaRowIds().filter((id) => !sources.has(`ROPA ${id}`));
    expect(missing, "add these ROPA rows to docs/compliance/PRIVACY_COVERAGE.md").toEqual([]);
  });

  it("every ARCHITECTURE §4 table is covered or excluded with a reason", () => {
    const sources = new Set(coverage.flatMap((row) => row.sources));
    const missing = architectureTables().filter((table) => !sources.has(table));
    expect(missing, "add these tables to docs/compliance/PRIVACY_COVERAGE.md").toEqual([]);
  });

  it("each covered category's words are on the Privacy Policy; each exclusion gives its reason", () => {
    expect(privacy).not.toBeNull();
    for (const row of coverage) {
      if (row.words.length === 0) {
        expect(row.excluded, `${row.category}: words or a reason`).not.toBe("");
        continue;
      }
      expect(row.excluded, `${row.category}: covered rows have no exclusion`).toBe("");
      for (const words of row.words)
        expect(policyText, `${row.category}: "${words}"`).toContain(words.toLowerCase());
    }
  });

  it("parses a row's sources, words and exclusion; a malformed row fails loudly", () => {
    const rows = parseCoverage(
      [
        "| Sources | Category | Privacy Policy words | Excluded because |",
        "|---|---|---|---|",
        "| ROPA 1; `users` | Account | email address; sign-in | |",
        "| `outbox` | Job queue | | Holds ids only |",
      ].join("\n"),
    );
    expect(rows).toEqual([
      {
        sources: ["ROPA 1", "users"],
        category: "Account",
        words: ["email address", "sign-in"],
        excluded: "",
      },
      { sources: ["outbox"], category: "Job queue", words: [], excluded: "Holds ids only" },
    ]);
    expect(() => parseCoverage("| Sources | Category |\n|---|---|\n| a | b |")).toThrow();
  });
});
