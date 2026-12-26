import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { reuseVerdict, type ReuseRun } from "./ci-reuse";

const MERGE = "c".repeat(40);
const WIP = "a".repeat(40);
const ME = 900;

const run = (over: Partial<ReuseRun>): ReuseRun => ({
  headSha: WIP,
  status: "completed",
  conclusion: "success",
  databaseId: 1,
  event: "push",
  ...over,
});
const deps = (over: Partial<Parameters<typeof reuseVerdict>[3]> = {}) => ({
  isAncestor: () => true,
  docsOnly: () => true,
  ...over,
});
/** The run that asks, always in the list and still going. */
const self = run({ headSha: MERGE, status: "in_progress", conclusion: "", databaseId: ME });

describe("ci-reuse: main doesn't repeat a green run of the same code", () => {
  it("[P0-14] a merge of a branch that passed, with only docs or progress files besides, counts as tested", () => {
    expect(reuseVerdict(MERGE, [self, run({})], ME, deps())).toEqual({ ok: true, via: WIP });
  });

  it("[P0-14] a fast-forward to the commit the branch run tested counts as tested", () => {
    expect(reuseVerdict(MERGE, [self, run({ headSha: MERGE })], ME, deps()).ok).toBe(true);
  });

  it("[P0-14] code that differs from the tested commit gets the full run", () => {
    expect(reuseVerdict(MERGE, [self, run({})], ME, deps({ docsOnly: () => false })).ok).toBe(
      false,
    );
  });

  it("[P0-14] a green run of a commit that isn't in main's history proves nothing", () => {
    expect(reuseVerdict(MERGE, [self, run({})], ME, deps({ isAncestor: () => false })).ok).toBe(
      false,
    );
  });

  it("[P0-14] a pull request's or a manual run never counts, only a push's", () => {
    for (const event of ["pull_request", "workflow_dispatch"]) {
      expect(reuseVerdict(MERGE, [self, run({ event })], ME, deps()).ok).toBe(false);
      expect(reuseVerdict(MERGE, [self, run({ event, headSha: MERGE })], ME, deps()).ok).toBe(
        false,
      );
    }
  });

  it.each([
    ["red", { conclusion: "failure" }],
    ["cancelled", { conclusion: "cancelled" }],
    ["still going", { status: "in_progress", conclusion: "" }],
  ])("[P0-14] a run that is %s isn't a pass", (_name, over) => {
    expect(reuseVerdict(MERGE, [self, run(over)], ME, deps()).ok).toBe(false);
  });

  it("[P0-14] an earlier red run of this very commit forces the full run", () => {
    const red = run({ headSha: MERGE, conclusion: "failure", databaseId: 2 });
    expect(reuseVerdict(MERGE, [self, red, run({})], ME, deps()).ok).toBe(false);
  });

  it("[P0-14] no runs at all: the full run", () => {
    expect(reuseVerdict(MERGE, [self], ME, deps()).ok).toBe(false);
  });
});

describe("ci.yml uses it safely", () => {
  type Job = { if?: string; needs?: string; permissions?: Record<string, string> };
  const jobs = (
    parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> }
  ).jobs;

  it("[P0-14] only a push to main asks, with read rights only", () => {
    expect(jobs.reuse?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(jobs.reuse?.permissions).toEqual({ contents: "read", actions: "read" });
  });

  it("[P0-14] the secrets scan and the image scan never depend on it", () => {
    for (const name of ["scans", "image"]) {
      expect(jobs[name]).toBeDefined();
      expect(jobs[name]?.needs).toBeUndefined();
      expect(jobs[name]?.if ?? "").not.toContain("reuse");
    }
  });

  it("[P0-14] every other job runs unless the answer is exactly 'true' (skipped or failed = full run)", () => {
    const rest = Object.entries(jobs).filter(([n]) => !["reuse", "scans", "image"].includes(n));
    expect(rest.length).toBeGreaterThanOrEqual(7);
    for (const [name, job] of rest) {
      expect(job.needs, name).toBe("reuse");
      expect(job.if, name).toBe("${{ !cancelled() && needs.reuse.outputs.tested != 'true' }}");
    }
  });
});
