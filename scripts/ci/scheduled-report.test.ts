import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// P2-16 step T code review MEDIUM: a job that hits `timeout-minutes` ends as cancelled, not failed (KI-342),
// so the scheduled run's issue job must open the issue for cancelled jobs too.
type Job = { needs?: string[]; if?: string };
const workflow = parse(readFileSync(".github/workflows/scheduled.yml", "utf8")) as {
  jobs: Record<string, Job>;
};
const report = workflow.jobs.report;

describe("scheduled.yml report job", () => {
  it("[P2-16] runs after every suite job, whatever their result", () => {
    expect(report?.needs).toEqual(
      expect.arrayContaining(["e2e", "e2e-extra", "perf", "k6", "zap"]),
    );
    expect(report?.if).toContain("always()");
  });

  it("[P2-16] opens the issue when a suite job failed or was cancelled (timed out), only on the schedule", () => {
    expect(report?.if).toContain("contains(needs.*.result, 'failure')");
    expect(report?.if).toContain("contains(needs.*.result, 'cancelled')");
    expect(report?.if).toContain("github.event_name == 'schedule'");
  });
});
