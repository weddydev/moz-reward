/**
 * P5-13 (criterion 2): every RUNBOOK procedure names its alert and its owner.
 *
 * Rule: every numbered section (`## N. Title`) is a procedure (something an operator does in response to a signal,
 * or a planned operation) and its first two lines after the heading are `**Alert:** …` and `**Owner:** …`, each
 * with text. The only exceptions are the reference sections below, which describe a signal or a tool rather than
 * a response to one; renaming or dropping one of them fails the test, so the list can't silently drift. "Alert:
 * none (…)" is a valid answer and says how the problem is found instead.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REFERENCE_SECTIONS = [
  "Alerts: what each email means",
  "Reading the System page",
  "Health endpoints",
  "Logs",
];

type Section = { num: number; title: string; body: string[] };

function runbookSections(markdown: string): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^## (\d+)\. (.+)$/.exec(line);
    if (heading) {
      current = { num: Number(heading[1]), title: heading[2]!.trim(), body: [] };
      sections.push(current);
    } else if (/^## /.test(line)) {
      current = null;
    } else if (current) {
      current.body.push(line);
    }
  }
  return sections;
}

/** What's wrong with one section's Alert/Owner lines (empty = fine). */
function alertOwnerProblems(section: Section): string[] {
  const [first, second] = section.body.filter((l) => l.trim() !== "");
  const problems: string[] = [];
  if (!/^\*\*Alert:\*\* \S/.test(first ?? ""))
    problems.push(`§${section.num} "${section.title}": first line isn't "**Alert:** …"`);
  if (!/^\*\*Owner:\*\* \S/.test(second ?? ""))
    problems.push(`§${section.num} "${section.title}": second line isn't "**Owner:** …"`);
  return problems;
}

const runbook = readFileSync(path.join(process.cwd(), "docs/RUNBOOK.md"), "utf8");

describe("[P5-13] RUNBOOK alert and owner lines", () => {
  const sections = runbookSections(runbook);

  it("numbers its sections 1, 2, 3 … with no gap or repeat", () => {
    expect(sections.length).toBeGreaterThan(40);
    expect(sections.map((s) => s.num)).toEqual(sections.map((_, i) => i + 1));
  });

  it("still has every reference section by its exact title", () => {
    const titles = sections.map((s) => s.title);
    for (const ref of REFERENCE_SECTIONS) expect(titles).toContain(ref);
  });

  it('starts every procedure with an "Alert:" line and an "Owner:" line', () => {
    const problems = sections
      .filter((s) => !REFERENCE_SECTIONS.includes(s.title))
      .flatMap(alertOwnerProblems);
    expect(problems).toEqual([]);
  });

  it("flags a procedure with a missing or empty line (negative fixture)", () => {
    const [missing, empty, ok] = runbookSections(
      [
        "## 1. Disk",
        "",
        "Some steps.",
        "## 2. Worker",
        "**Alert:** ",
        "**Owner:** developers.",
        "## 3. Redis",
        "",
        "**Alert:** `health.redis` (§1).",
        "**Owner:** developers.",
      ].join("\n"),
    );
    expect(alertOwnerProblems(missing!)).toHaveLength(2);
    expect(alertOwnerProblems(empty!)).toEqual([`§2 "Worker": first line isn't "**Alert:** …"`]);
    expect(alertOwnerProblems(ok!)).toEqual([]);
  });
});
