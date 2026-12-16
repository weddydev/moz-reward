import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SWEEP_NAMES } from "@/server/ops/sweeps";
import { PURGE_RULE_KEYS, RETENTION_SCHEDULE } from "./retention";

/** The "Data" column of COMPLIANCE §2.6, read from the document itself. */
function scheduleRows(): string[] {
  const doc = readFileSync(join(process.cwd(), "docs/COMPLIANCE.md"), "utf8");
  const section = doc.split("### 2.6 Retention schedule")[1]?.split("\n### ")[0] ?? "";
  return section
    .split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("| Data |"))
    .map((l) => l.split("|")[1]?.trim() ?? "")
    .filter(Boolean);
}

describe("[P2-13] retention schedule coverage (COMPLIANCE §2.6)", () => {
  it("maps every row of the schedule to a rule, a job, a later task or infrastructure", () => {
    const rows = scheduleRows();
    expect(rows.length).toBeGreaterThanOrEqual(18);
    for (const row of rows) expect(RETENTION_SCHEDULE[row], row).toBeDefined();
    // And nothing stale: every mapped row is still in the document.
    expect(Object.keys(RETENTION_SCHEDULE).sort()).toEqual([...rows].sort());
  });

  it("uses every row rule of the job somewhere in the schedule", () => {
    const used = new Set(
      Object.values(RETENTION_SCHEDULE).flatMap((h) => (h.by === "retention" ? h.rules : [])),
    );
    for (const rule of PURGE_RULE_KEYS) expect(used.has(rule), rule).toBe(true);
    expect(used.has("notificationMonths")).toBe(true);
    expect(used.has("auditMonths")).toBe(true);
    expect(used.has("inactiveFlagged")).toBe(true);
  });

  it("names a task for every category whose table arrives later", () => {
    for (const [row, h] of Object.entries(RETENTION_SCHEDULE))
      if (h.by === "later") expect(h.task, row).toMatch(/^P[0-5]-\d{2}$/);
  });

  it("[P2-16] every row says how it is handled: known rules, a scheduled job that exists, or a written note", () => {
    const rules = new Set<string>([
      ...PURGE_RULE_KEYS,
      "notificationMonths",
      "auditMonths",
      "inactiveFlagged",
    ]);
    const jobs = new Set<string>(SWEEP_NAMES);
    for (const [row, h] of Object.entries(RETENTION_SCHEDULE)) {
      expect(["retention", "job", "later", "kept", "runbook"], row).toContain(h.by);
      if (h.by === "retention") {
        expect(h.rules.length, row).toBeGreaterThan(0);
        for (const rule of h.rules) expect(rules.has(rule), `${row}: ${rule}`).toBe(true);
      } else {
        expect(h.note.trim().length, row).toBeGreaterThan(0);
      }
      if (h.by === "job") expect(jobs.has(h.job), `${row}: ${h.job}`).toBe(true);
    }
  });
});

describe("[P5-12] removals that are a dated RUNBOOK step, not a rule (C-316)", () => {
  const runbook = readFileSync(join(process.cwd(), "docs/RUNBOOK.md"), "utf8");
  const headings = runbook.split("\n").filter((l) => l.startsWith("## "));

  it("shop invoices and payment records: a yearly step from Jan 2034, none due before (first production invoices 2027)", () => {
    const h = RETENTION_SCHEDULE["Shop invoices and payment records"];
    expect(h?.by).toBe("runbook");
    if (h?.by !== "runbook") return;
    expect(h.firstDue).toBe("2034-01-01");
    expect(h.note).toMatch(/6 years/);
  });

  it("every RUNBOOK-step row names a section that exists and says its first date in UK form", () => {
    for (const [row, h] of Object.entries(RETENTION_SCHEDULE)) {
      if (h.by !== "runbook") continue;
      const heading = headings.find((l) => l.includes(h.section));
      expect(heading, row).toBeDefined();
      const body = runbook.split(heading ?? "")[1]?.split("\n## ")[0] ?? "";
      const [y, m, d] = h.firstDue.split("-").map(Number);
      const uk = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1)).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
      expect(body, row).toContain(uk);
    }
  });
});
