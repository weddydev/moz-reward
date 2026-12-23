import { describe, expect, it } from "vitest";
import { type Snapshot, compareSnapshots, parseSnapshot, reconcileArgs } from "./load-reconcile";

const T0 = "2026-12-23T04:00:00.123456Z";
const before: Snapshot = {
  v: 1,
  takenAt: T0,
  database: "moz",
  since: null,
  outbox: {
    total: 100,
    open: 4,
    pending: 1,
    oldestPendingSec: 0,
    deferred: 1,
    completed: 95,
    failed: 1,
  },
  missingJobs: [],
  queues: [],
  failedJobsUnresolved: 1,
  sinceStart: null,
  integrity: { checked: 50, issues: { membership_counters: 1, receipt_numbers: 0 } },
};
const after = (
  over: Partial<Snapshot> = {},
  since: Partial<NonNullable<Snapshot["sinceStart"]>> = {},
): Snapshot => ({
  ...before,
  takenAt: "2026-12-23T05:00:00.000000Z",
  since: T0,
  sinceStart: {
    earlierStillOpenOrFinishedSince: 4,
    created: 20,
    failed: 0,
    duplicateNotices: 0,
    duplicateSends: 0,
    ...since,
  },
  ...over,
});
const found = (s: Snapshot) => compareSnapshots(before, s).mismatches;

describe("[P5-11] load-reconcile", () => {
  it("[P5-11] passes when every earlier row is accounted for; an old integrity issue is not this run's", () => {
    const r = compareSnapshots(before, after());
    expect(r.mismatches).toEqual([]);
    expect(r.lines.at(-1)).toBe("reconcile: PASS");
    // A dead-lettered job an admin retried meanwhile adds one: more is never a loss.
    expect(found(after({}, { earlierStillOpenOrFinishedSince: 5 }))).toEqual([]);
  });

  it("[P5-11] finds rows that vanished, jobs gone from Redis, a stuck relay and jobs given up on", () => {
    expect(found(after({}, { earlierStillOpenOrFinishedSince: 2 }))).toEqual([
      "2 outbox row(s) open before the run are gone",
    ]);
    const job = { id: "a", queue: "notifications", jobName: "push" };
    expect(found(after({ missingJobs: [job, { ...job, id: "b" }] }))).toEqual([
      "2 dispatched job(s) are not in Redis (notifications:push 2)",
    ]);
    const stuck = { ...before.outbox, pending: 3, oldestPendingSec: 121 };
    expect(found(after({ outbox: stuck }))[0]).toMatch(/3 outbox row\(s\) not dispatched/);
    expect(found(after({ outbox: { ...stuck, oldestPendingSec: 5 } }))).toEqual([]);
    expect(found(after({}, { failed: 1 }))).toEqual(["1 job(s) given up on since"]);
  });

  it("[P5-11] finds side effects done twice and new integrity issues", () => {
    expect(found(after({}, { duplicateNotices: 2, duplicateSends: 1 }))).toEqual([
      "2 notice(s) written twice",
      "1 email or push job(s) written twice",
    ]);
    const issues = { membership_counters: 2, receipt_numbers: 1 };
    expect(found(after({ integrity: { checked: 50, issues } }))).toEqual([
      "integrity membership_counters: 2 issue(s), 1 before",
      "integrity receipt_numbers: 1 issue(s), 0 before",
    ]);
  });

  it("[P5-11] jobs still running are a note to read again, not a loss", () => {
    const q = { name: "email", waiting: 2, active: 1, delayed: 0, failed: 0, lagSec: 1 };
    const r = compareSnapshots(before, after({ queues: [q] }));
    expect(r.mismatches).toEqual([]);
    expect(r.lines.join("\n")).toContain("3 job(s) still waiting or running");
  });

  it("[P5-11] refuses readings that don't belong together", () => {
    expect(() => found(after({ database: "other" }))).toThrow(/two databases/);
    expect(() => found(after({ since: "2026-12-23T03:00:00.000000Z" }))).toThrow(/--since/);
    expect(() => compareSnapshots(before, before)).toThrow(/--since/);
    expect(() => found(after({ takenAt: "2026-12-23T03:00:00.000000Z" }))).toThrow(/not later/);
    expect(() => parseSnapshot('{"v":2}')).toThrow(/not a load-reconcile/);
    expect(parseSnapshot(JSON.stringify(before))).toEqual(before);
  });

  it("[P5-11] parses its two commands", () => {
    expect(reconcileArgs(["read"])).toEqual({ command: "read", since: null });
    expect(reconcileArgs(["read", "--since", T0])).toEqual({ command: "read", since: T0 });
    expect(reconcileArgs(["compare", "a", "b"])).toEqual({
      command: "compare",
      before: "a",
      after: "b",
    });
    for (const bad of [[], ["read", "--since"], ["read", "--since", "yesterday"], ["compare", "a"]])
      expect(reconcileArgs(bad)).toHaveProperty("error");
  });
});
