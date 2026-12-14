import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * P5-07 criterion 1: `docs/SECURITY_REPORT.md` maps every SECURITY.md checkbox (§2–§15) to its evidence. This guard
 * keeps the two files in step: the same items in the same order, a known status per row, every cited file present,
 * every deferral naming a real DECISIONS heading and a target task, and a box ticked exactly when its row is not
 * `open`. Step H then leaves no row `open`.
 */
type Item = { id: string; ticked: boolean };
type Row = { id: string; status: string; evidence: string };

const STATUSES = new Set(["evidence", "deferred", "open"]);
/** A backticked repo path: has a folder and a known file extension. */
const CITED_PATH =
  /`([\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+\.(?:ts|tsx|mjs|js|sql|yml|yaml|md|json|sh))`/g;

function securityItems(text: string): Item[] {
  const items: Item[] = [];
  let section: string | null = null;
  let k = 0;
  for (const line of text.split("\n")) {
    const heading = /^## (\d+)\. /.exec(line);
    if (heading) {
      section = heading[1] ?? null;
      k = 0;
      continue;
    }
    const box = /^- \[( |x)\] /.exec(line);
    if (box && section) {
      k += 1;
      items.push({ id: `${section}.${String(k)}`, ticked: box[1] === "x" });
    }
  }
  return items;
}

function reportRows(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    const m = /^\| (\d+\.\d+) \| .+? \| (\w+) \| (.*) \|$/.exec(line);
    if (m) rows.push({ id: m[1] ?? "", status: m[2] ?? "", evidence: m[3] ?? "" });
  }
  return rows;
}

const security = readFileSync("docs/SECURITY.md", "utf8");
const report = readFileSync("docs/SECURITY_REPORT.md", "utf8");
const decisions = readFileSync("progress/DECISIONS.md", "utf8")
  .split("\n")
  .filter((l) => l.startsWith("## "));

describe("[P5-07] SECURITY_REPORT.md maps every SECURITY.md item to its evidence (criterion 1)", () => {
  const items = securityItems(security);
  const rows = reportRows(report);

  it("has one row per checkbox, same ids, same order", () => {
    expect(items.length).toBeGreaterThan(100); // the parser really read the checklist
    expect(rows.map((r) => r.id)).toEqual(items.map((i) => i.id));
  });

  it("every row has a known status and says something", () => {
    for (const r of rows) {
      expect(STATUSES.has(r.status), `${r.id}: ${r.status}`).toBe(true);
      expect(r.evidence.trim().length, r.id).toBeGreaterThan(3);
    }
  });

  it("every cited file exists", () => {
    for (const r of rows)
      for (const m of r.evidence.matchAll(CITED_PATH))
        expect(existsSync(m[1] ?? ""), `${r.id} cites ${String(m[1])}`).toBe(true);
  });

  it("an evidence row cites at least one file; a deferral names a DECISIONS heading and a target task", () => {
    for (const r of rows.filter((x) => x.status === "evidence"))
      expect([...r.evidence.matchAll(CITED_PATH)].length, r.id).toBeGreaterThan(0);
    for (const r of rows.filter((x) => x.status === "deferred")) {
      const heading = /DECISIONS "([^"]+)"/.exec(r.evidence)?.[1];
      expect(heading, `${r.id} names no DECISIONS heading`).toBeTruthy();
      expect(
        decisions.some((h) => h.includes(heading ?? "\u0000")),
        `${r.id}: no heading containing "${String(heading)}"`,
      ).toBe(true);
      expect(r.evidence, `${r.id} names no target task`).toMatch(/\b(P\d-\d\d|post-launch)\b/);
    }
  });

  it("a box is ticked exactly when its row is not open", () => {
    const status = new Map(rows.map((r) => [r.id, r.status]));
    for (const i of items)
      expect({ id: i.id, ticked: i.ticked }).toEqual({
        id: i.id,
        ticked: status.get(i.id) !== "open",
      });
  });

  it("the guard itself: a missing file, an unknown heading and an out-of-step tick are caught", () => {
    expect(reportRows("| 3.1 | x | evidence | `scripts/nope/missing.ts` |")[0]?.evidence).toContain(
      "missing.ts",
    );
    expect(existsSync("scripts/nope/missing.ts")).toBe(false);
    expect(decisions.some((h) => h.includes("no such decision heading"))).toBe(false);
    expect(securityItems("## 3. A\n- [x] one\n- [ ] two\n")).toEqual([
      { id: "3.1", ticked: true },
      { id: "3.2", ticked: false },
    ]);
  });
});
