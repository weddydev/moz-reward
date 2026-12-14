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
    }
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

  it("[P5-06] a citation followed by a quoted test title points at the line with that title", () => {
    // Lines move when a file is edited; a cited `it` line that no longer holds its title is stale.
    const plain = (s: string) => s.replace(/\\/g, "").replace(/\s+/g, " ");
    const stale: string[] = [];
    for (const row of rows)
      for (const m of row.evidence.matchAll(/`([\w./()[\]-]+):(\d+)` "((?:[^"\\]|\\.)+)"/g)) {
        const [, path = "", line = "0", title = ""] = m;
        const head = plain(title).split("…")[0]?.trim().slice(0, 40) ?? "";
        let text = "";
        try {
          const all = read(path).split("\n");
          const at = Number(line) - 1;
          // An it.each(table)(title, …) names its title after the table: look ahead to it.
          const span = /\b(it|test|describe)\.each\b/.test(all[at] ?? "") ? 40 : 1;
          text = plain(all.slice(at, at + span).join(" "));
        } catch {
          text = "";
        }
        if (head && !text.includes(head)) stale.push(`${row.id}: ${path}:${line} "${head}"`);
      }
    expect(stale).toEqual([]);
  });
});
