import { describe, expect, it } from "vitest";
import { type ClearFacts, clearChecks } from "./check-clear";

const PROGRESS = [
  "Baton: held by talha.syed since 2026-11-11 13:21 IST",
  "- **Last updated:** 2026-11-11 14:20 IST, talha.syed (checkpoint: P0-09 on `wip/P0-09` `a3246f9`)",
].join("\n");
const LOG = "## 2026-11-11 (13:40–14:20 IST) — P0 — step B\nDone: …";

const PHASES = "## Where we are now\n\n**Updated: 11 Nov 2026, 14:20 IST, lane A.** This part …";

const facts = (over: Partial<ClearFacts> = {}): ClearFacts => ({
  today: "2026-11-11",
  branch: "wip/P0-09",
  dirty: [],
  stashes: 0,
  upstream: "origin/wip/P0-09",
  aheadOfUpstream: 0,
  mainAheadOfOrigin: 0,
  head: "a3246f9",
  progress: PROGRESS,
  sessionLog: LOG,
  phases: PHASES,
  ...over,
});
const failing = (f: ClearFacts): string[] =>
  clearChecks(f)
    .filter((c) => !c.ok)
    .map((c) => c.name);

describe("[P0-17] clear:check (safe to /clear)", () => {
  it("passes when everything is saved, pushed and handed off", () => {
    expect(failing(facts())).toEqual([]);
  });
  it.each([
    ["uncommitted files", { dirty: [" M src/a.ts"] }, "working tree clean"],
    ["a stash", { stashes: 1 }, "no stashed work"],
    ["a branch never pushed", { upstream: null }, "branch wip/P0-09 pushed"],
    ["unpushed commits on the branch", { aheadOfUpstream: 2 }, "branch wip/P0-09 pushed"],
    ["unpushed commits on main", { mainAheadOfOrigin: 1 }, "main pushed"],
    ["a stale PROGRESS", { today: "2026-11-12" }, "PROGRESS on origin/main updated today"],
    [
      "no session log entry today",
      { sessionLog: "## 2026-11-10 — old" },
      "SESSION_LOG on origin/main has an entry today",
    ],
    [
      "a handoff that names an older wip commit",
      { head: "b999999" },
      "handoff names wip/P0-09 and its HEAD b999999",
    ],
  ] as const)("fails on %s", (_name, over, check) => {
    expect(failing(facts(over))).toContain(check);
  });
  // 29 Dec 2026: talha.syed follows the work in PHASES.md (CLAUDE.md "PHASES.md is the tracker").
  it.each([
    ["dated yesterday", PHASES.replace("11 Nov", "10 Nov")],
    ["dated the 1st, not the 11th", PHASES.replace("11 Nov", "1 Nov")],
    ["without its Updated line", "# PHASES"],
    ["with today's date only in another line", `${PHASES.replace("11 Nov", "9 Nov")}\n11 Nov 2026`],
  ])("fails on a PHASES tracker %s", (_name, phases) => {
    expect(failing(facts({ phases }))).toEqual(["PHASES tracker on origin/main updated today"]);
  });
  it("reads the tracker's date on a one-digit day", () => {
    const today = "2026-12-01";
    const phases = PHASES.replace("11 Nov", "1 Dec");
    expect(failing(facts({ today, phases }))).not.toContain(
      "PHASES tracker on origin/main updated today",
    );
  });
  // 29 Dec 2026: the next chat opened in a folder with old rules, and the check had said SAFE.
  it("fails when the folder the next chat opens in has older rules than origin/main", () => {
    const stale = { path: "/x/moz-reward", stale: ["CLAUDE.md", ".claude/commands/autopilot.md"] };
    const check = clearChecks(facts({ chatFolder: stale })).find((c) => !c.ok);
    expect(check?.name).toBe("the next chat's folder has main's rules");
    expect(check?.detail).toContain("/x/moz-reward");
    expect(check?.detail).toContain(".claude/commands/autopilot.md");
    expect(failing(facts({ chatFolder: { path: "/x/moz-reward", stale: [] } }))).toEqual([]);
  });
  it("accepts a checkout without a branch only when its commit is on origin/main", () => {
    const detached = { branch: "", upstream: null, head: "zzzzzzz" };
    expect(failing(facts({ ...detached, headOnMain: true }))).toEqual([]);
    expect(failing(facts({ ...detached, headOnMain: false }))).toEqual([
      "HEAD without a branch is on origin/main",
    ]);
  });
  it("accepts an untracked file only when the handoff names it", () => {
    const dirty = ['?? "My Skill.zip"'];
    expect(failing(facts({ dirty }))).toEqual(["working tree clean"]);
    const progress = `${PROGRESS}\n- untracked "My Skill.zip" is the human's`;
    expect(failing(facts({ dirty, progress }))).toEqual([]);
    expect(failing(facts({ dirty: [' M "My Skill.zip"'], progress }))).toEqual([
      "working tree clean",
    ]);
  });
  it("on main, does not ask the handoff to name a wip commit", () => {
    expect(failing(facts({ branch: "main", upstream: "origin/main", head: "zzzzzzz" }))).toEqual(
      [],
    );
  });
});
