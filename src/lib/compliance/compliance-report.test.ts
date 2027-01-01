import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const SEPARATOR = /^\|[\s|:-]+\|$/;

/**
 * The rules of COMPLIANCE §1–§8, counted as `docs/plans/p5-06.md` §2 states: under a numbered heading
 * (`## 1.`, `### 2.6`), every non-blank line that is not a heading, a table's header or separator row, or a lead-in
 * (a line ending in ":", whose items below carry its words) is one rule. Ids are `<section>-<nn>` in document order.
 */
function complianceRuleIds(doc: string): string[] {
  const lines = doc.split("\n").map((l) => l.trimEnd());
  const counters = new Map<string, number>();
  const ids: string[] = [];
  let section: string | null = null;
  lines.forEach((line, i) => {
    const heading = /^#{2,3} (\d+(?:\.\d+)?)\.? /.exec(line);
    if (heading) {
      section = heading[1] ?? null;
      return;
    }
    if (section === null || line.trim() === "" || line.startsWith("#")) return;
    if (SEPARATOR.test(line)) return;
    if (line.startsWith("|") && SEPARATOR.test(lines[i + 1] ?? "")) return;
    if (line.endsWith(":")) return;
    const n = (counters.get(section) ?? 0) + 1;
    counters.set(section, n);
    ids.push(`${section}-${String(n).padStart(2, "0")}`);
  });
  return ids;
}

type ReportRow = { id: string; status: string; evidence: string };

function reportRows(doc: string): ReportRow[] {
  return [...doc.matchAll(/^\| (\d+(?:\.\d+)?-\d{2}) \|(.*)\|\s*$/gm)].map((m) => {
    const cells = (m[2] ?? "").split(" | ").map((c) => c.trim());
    return { id: m[1] ?? "", status: cells[1] ?? "", evidence: cells[2] ?? "" };
  });
}

const rules = complianceRuleIds(read("docs/COMPLIANCE.md"));
const reportDoc = read("docs/COMPLIANCE_REPORT.md");
const rows = reportRows(reportDoc);

/**
 * An Open row is allowed only as "CARRIED to its fix" (P5-06 edge case, P5-B close review): the status names
 * the task (`Open — P5-nn`) and the evidence names the carry (`C-nnn`) or the task's criterion.
 */
function openCarried(row: { status: string; evidence: string }): boolean {
  return /^Open — P5-\d\d\b/.test(row.status) && /\bC-\d+\b|\bcriterion\b/.test(row.evidence);
}

const plain = (s: string): string => s.replace(/\\/g, "").replace(/\s+/g, " ");

/** The titles of a test file: the text given to `it(`, `test(`, `describe(` (or their `.each`), never a comment's. */
export function testTitles(code: string): string[] {
  const live = code.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  return [
    ...live.matchAll(
      /\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*(?:async\b|\(|\{|function\b|\w+\s*=>)/g,
    ),
  ].map((m) => plain(m[2] ?? ""));
}

describe("[P5-06] COMPLIANCE_REPORT has one row per COMPLIANCE §1–§8 rule", () => {
  it("[P5-06] counts the rules of every section, §1 to §8", () => {
    const sections = new Set(rules.map((id) => id.split("-")[0]));
    for (const s of [
      "1",
      "2",
      "2.1",
      "2.2",
      "2.3",
      "2.4",
      "2.5",
      "2.6",
      "2.7",
      "2.8",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
    ]) {
      expect(sections.has(s), `§${s} has no counted rule`).toBe(true);
    }
  });

  it("[P5-06] the rows are exactly the counted rules, in order, once each", () => {
    expect(rows.map((r) => r.id)).toEqual(rules);
  });

  it("[P5-06] the header states the rule count and the row count, and both match", () => {
    const stated = /Rules counted: (\d+) · Rows: (\d+)/.exec(reportDoc);
    expect(stated, "header line 'Rules counted: N · Rows: N'").not.toBeNull();
    expect(Number(stated?.[1])).toBe(rules.length);
    expect(Number(stated?.[2])).toBe(rows.length);
  });

  it("[P5-06] every row is Met, Deferred or Open; Met names a test or a file:line, Deferred an H- item", () => {
    for (const row of rows) {
      expect(row.status, row.id).toMatch(/^(Met|Deferred|Open)\b/);
      if (row.status.startsWith("Met")) {
        expect(row.evidence, `${row.id}: Met needs \`path:line\` evidence`).toMatch(
          /`[\w./()[\]-]+:\d+`/,
        );
      }
      if (row.status.startsWith("Deferred")) {
        expect(row.evidence, `${row.id}: Deferred needs an H- item`).toMatch(/\bH-\d+/);
      }
      if (row.status.startsWith("Open")) expect(openCarried(row), row.id).toBe(true);
    }
  });

  it("[P5-06] an Open row is refused unless it names its task and its carry (red first)", () => {
    expect(openCarried({ status: "Open", evidence: "a gap, no owner" })).toBe(false);
    expect(openCarried({ status: "Open — P5-12", evidence: "a gap, task only" })).toBe(false);
    expect(openCarried({ status: "Open — P5-12", evidence: "CARRIED C-315" })).toBe(true);
    expect(openCarried({ status: "Open — P5-01", evidence: 'P5-01 "Deletion" criterion' })).toBe(
      true,
    );
  });

  it("[P5-06] every cited `path:line` is a file that has that line", () => {
    const missing: string[] = [];
    for (const row of rows) {
      for (const m of row.evidence.matchAll(/`([\w./()[\]-]+):(\d+)`/g)) {
        const [, path = "", line = "0"] = m;
        let lines = 0;
        try {
          lines = read(path).split("\n").length;
        } catch {
          lines = 0;
        }
        if (Number(line) < 1 || Number(line) > lines) missing.push(`${row.id}: ${path}:${line}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("[P5-06] a title counts only as a test's own title, not in a comment or a message (red first)", () => {
    const live = 'it("[X] keeps the row", async () => {});\ntest.each([1])("[X] each", (n) => n);';
    expect(testTitles(live)).toEqual(["[X] keeps the row", "[X] each"]);
    for (const gone of [
      '// it("[X] keeps the row", async () => {});',
      '/* was: it("[X] keeps the row", () => {}) */',
      'expect(1, "[X] keeps the row").toBe(1);',
    ])
      expect(testTitles(gone), gone).toEqual([]);
  });

  it("[P5-06] a test title quoted after a citation still exists in the cited file", () => {
    // Checked per file, not per line: another lane's edit above a cited line must not turn its checks red.
    // Lines are repointed by the report's owner at each rebase (KI-364).
    const gone: string[] = [];
    for (const row of rows)
      for (const m of row.evidence.matchAll(/`([\w./()[\]-]+):(\d+)` "((?:[^"\\]|\\.)+)"/g)) {
        const [, path = "", line = "0", title = ""] = m;
        const head = plain(title).split("…")[0]?.trim().slice(0, 40) ?? "";
        let titles: string[] = [];
        try {
          titles = testTitles(read(path));
        } catch {
          titles = [];
        }
        if (head && !titles.some((t) => t.includes(head)))
          gone.push(`${row.id}: ${path}:${line} "${head}"`);
      }
    expect(gone).toEqual([]);
  });
});
