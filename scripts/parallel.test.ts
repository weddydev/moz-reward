import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ClearFacts, clearChecks } from "./check-clear";
import { checkJournal, type JournalEntry, type Snapshot } from "./check-migrations";
import { resolveTaskIds } from "./gate-task";
import {
  addRow,
  adhocFor,
  dependsLine,
  heldBy,
  inRanges,
  laneBlock,
  laneFor,
  mainWorktree,
  nextFor,
  planMainSync,
  parseItem,
  parseParallel,
  phaseTasks,
  removeRows,
  requirements,
  setKey,
  type StewardFacts,
  stewardFindings,
  subphaseTasks,
  ticked,
  unmet,
  verdict,
} from "./lib/parallel";
import { branchFor, claimEdit, codeBehind, describeNext, laneOverlap } from "./parallel";
import {
  alreadyAfter,
  concurrentRenames,
  nameOf,
  ownEntries,
  ownMigrations,
} from "./parallel-migrations";

const PARALLEL = `# PARALLEL

Mode: parallel
Landing: free
Main: green
Staging: open
Done: PX-01

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, T-20–29 |
| B | Badshah | badshah | C-300–399, KI-300–399, H-80–99, T-30–39 |

## Queues
Lane A queue: PX-01, P2-10, P2-B close, P2-14, P3 brief, P3-04, P3-09
Lane B queue: P2-12, P2-13, P2-C close, P2-16, P2 close, P3-01, P3-11, P3-14

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| — | — | — | — | — |

## Shared-file locks
| Path | Lane | Item | Since |
|---|---|---|---|
| — | — | — | — |
`;

const PHASES = `## P2 — Shop dashboard
**P2-B · Onboarding and billing**

- [x] P2-09 · Applications
- [ ] P2-10 · Plan state machine and restricted mode
- [ ] P2-B closed with \`/subphase-complete\`

**P2-C · Admin core**

- [ ] P2-12 · Admin shops
- [ ] P2-13 · Admin customers
- [ ] P2-14 · Admin QR & NFC batches
- [ ] P2-16 · Phase hardening
- [ ] P2-C closed with \`/subphase-complete\`
- [ ] P2 closed with \`/phase-complete\`

## P3 — Engagement
**P3-A · Reviews**

- [ ] P3-01 · Rate your visit (customer)
- [ ] P3-04 · Offers model
- [ ] P3-08 · Announcements
- [ ] P3-09 · Happy hour gold
- [ ] P3-11 · Refer a friend
- [ ] P3-14 · Phase hardening
- [ ] P3-A closed with \`/subphase-complete\`
`;

const P2 = `### P2-10 · Plan
**Depends on:** P2-09.
### P2-12 · Admin shops
**Depends on:** P2-09.
### P2-13 · Admin customers
**Depends on:** P2-12.
### P2-14 · Admin QR
**Depends on:** P2-06.
### P2-16 · Hardening
**Depends on:** all P2 tasks.
`;
const P3 = `### P3-01 · Rate
**Depends on:** P2 complete.
### P3-04 · Offers
**Depends on:** P2-05 (uploads), P2-10 (plan restrictions).
### P3-09 · Happy hour
**Depends on:** P1-06, P3-08.
### P3-11 · Refer
**Depends on:** P1-12.
### P3-14 · Hardening
**Depends on:** all P3 tasks.
`;
// P2-05, P2-06, P1-06, P1-12 sit in earlier (ticked) phases.
const EARLIER = "- [x] P1-06 · x\n- [x] P1-12 · x\n- [x] P2-05 · x\n- [x] P2-06 · x\n";
const phaseFiles = new Map([
  ["P2", P2],
  ["P3", P3],
]);
const tick = (md: string, ...ids: string[]) =>
  ids.reduce(
    (s, id) =>
      s
        .replace(`- [ ] ${id} ·`, `- [x] ${id} ·`)
        .replace(`- [ ] ${id} closed with`, `- [x] ${id} closed with`),
    md,
  );
const ctxOf = (phasesMd: string) => ({ phasesMd: EARLIER + phasesMd, phaseFiles });

describe("[PX-01] PARALLEL.md parsing and edits", () => {
  it("reads mode, slot, lanes with ID ranges, queues and the done list", () => {
    const s = parseParallel(PARALLEL);
    expect(s.mode).toBe("parallel");
    expect(s.landing).toBe("free");
    expect(s.done).toEqual(["PX-01"]);
    expect(s.lanes.map((l) => [l.id, l.match])).toEqual([
      ["A", "talha"],
      ["B", "badshah"],
    ]);
    expect(s.lanes[1]?.ranges).toContainEqual({ prefix: "C", from: 300, to: 399 });
    expect(s.queues.get("B")?.[0]).toBe("P2-12");
    expect(s.claims).toEqual([]);
    expect(s.locks).toEqual([]);
  });

  it("treats a missing or switched-off file as mode off", () => {
    expect(parseParallel("").mode).toBe("off");
    expect(parseParallel(setKey(PARALLEL, "Mode", "off")).mode).toBe("off");
  });

  it("finds the lane from the git user name, case-insensitively, and none for a stranger", () => {
    const s = parseParallel(PARALLEL);
    expect(laneFor(s, "talha.syed")?.id).toBe("A");
    expect(laneFor(s, "BADSHAH Khan")?.id).toBe("B");
    expect(laneFor(s, "someone")).toBeNull();
  });

  it("knows its own landing slot by the developer name the slot records, whatever the match is (KI-305)", () => {
    const s = parseParallel(PARALLEL);
    const [a, fixtureB] = s.lanes;
    if (!a || !fixtureB) throw new Error("two lanes expected");
    const b = { ...fixtureB, match: "badeshah" }; // the committed file's match for lane B
    // `slot take` writes "<item> by <developer> since …"; lane B's match ("badeshah") isn't in "Badshah".
    expect(heldBy(`P2-12 by ${b.developer} since 2026-12-03 17:11`, b)).toBe(true);
    expect(heldBy(`P2-12 by ${b.developer} since 2026-12-03 17:11`, a)).toBe(false);
    expect(heldBy(`P2-14 by ${a.developer} since 2026-12-03 18:00`, a)).toBe(true);
    expect(heldBy(`RED by ${a.developer} — e2e`, b)).toBe(false);
  });

  it("adds a claim over the placeholder, removes it and puts the placeholder back", () => {
    const one = addRow(PARALLEL, "Claims", [
      "P2-12",
      "B",
      "wip/P2-12",
      "2026-12-03 10:00",
      "src/features/admin/",
    ]);
    expect(parseParallel(one).claims).toEqual([
      {
        item: "P2-12",
        lane: "B",
        branch: "wip/P2-12",
        since: "2026-12-03 10:00",
        areas: "src/features/admin/",
      },
    ]);
    const two = addRow(one, "Claims", ["P2-10", "A", "wip/P2-10", "2026-12-03 10:01", "x"]);
    expect(parseParallel(two).claims.map((c) => c.item)).toEqual(["P2-12", "P2-10"]);
    const back = removeRows(removeRows(two, "Claims", "P2-12"), "Claims", "P2-10");
    expect(parseParallel(back).claims).toEqual([]);
    expect(back).toContain("| — | — | — | — | — |");
    // The locks table is untouched by claim edits.
    expect(parseParallel(back).locks).toEqual([]);
  });

  it("[P5-14] refuses a `|` or a control character in any cell of a claim or a lock: it would break or forge a row", () => {
    for (const bad of ["a | b", "a\n| x | A |", "a\r", "a\tb", "a\u0000", "a\u0085"]) {
      for (const cells of [
        [bad, "A", "P2-10", "t"],
        ["src/proxy.ts", "A", bad, "t"],
      ])
        expect(() => addRow(PARALLEL, "Shared-file locks", cells), JSON.stringify(bad)).toThrow(
          /can't hold/,
        );
      expect(() => addRow(PARALLEL, "Claims", ["P2-10", "A", "wip/P2-10", "t", bad])).toThrow(
        /can't hold/,
      );
    }
  });

  it("refuses to set a key the file doesn't have", () => {
    expect(() => setKey(PARALLEL, "Nope", "x")).toThrow(/no "Nope:" line/);
  });

  /** `PX-nn`, or an ad-hoc item of this lane (`fix-…`, `fu-<this lane>-…`; KI-249). */
  const isProcessItem = (raw: string, lane: string) =>
    /^PX-\d{2}$/.test(raw) || adhocFor(raw, lane);

  it("a queue's process item is PX-nn or a well-formed ad-hoc item of that lane, nothing else", () => {
    for (const ok of ["PX-04", "fu-A-c313", "fix-qa-1212-1"])
      expect(isProcessItem(ok, "A"), ok).toBe(true);
    for (const bad of [
      "DR-01 (finish)",
      "fu-B-c114",
      "fu-A-",
      "fu-c313",
      "fix",
      "P5-1",
      "notes",
      "",
    ])
      expect(isProcessItem(bad, "A"), bad).toBe(false);
  });

  // The queues are live data the human re-orders (PX-02 was queued on 3 Dec), so this checks their
  // shape, never which items sit where (KI-200).
  it("the committed PARALLEL.md parses: both lanes, well-formed queues, no item twice", () => {
    const s = parseParallel(readFileSync("progress/PARALLEL.md", "utf8"));
    expect(s.lanes.map((l) => l.developer)).toEqual(["talha.syed", "Badshah"]);
    for (const lane of ["A", "B"]) {
      const queue = s.queues.get(lane) ?? [];
      expect(queue.length).toBeGreaterThan(0);
      for (const raw of queue) {
        const item = parseItem(raw);
        if (item.kind === "process") expect(isProcessItem(raw, lane), raw).toBe(true);
      }
    }
    const all = [...s.queues.values()].flat();
    expect(new Set(all).size).toBe(all.length); // no item in both queues
  });
});

describe("[PX-01] queue items and their requirements", () => {
  it("parses the five kinds of item", () => {
    expect(parseItem("P2-12")).toMatchObject({ kind: "task", phase: "P2" });
    expect(parseItem("P2-B close")).toMatchObject({ kind: "subphase-close", id: "P2-B" });
    expect(parseItem("P2 close")).toMatchObject({ kind: "phase-close", id: "P2" });
    expect(parseItem("P3 brief")).toMatchObject({ kind: "brief", phase: "P3" });
    expect(parseItem("PX-01")).toMatchObject({ kind: "process" });
  });

  it("a task ID may carry a lowercase letter suffix (P3-02b) and round-trips through PHASES.md", () => {
    expect(parseItem("P3-02b")).toMatchObject({ kind: "task", id: "P3-02b", phase: "P3" });
    expect(parseItem("PX-01")).toMatchObject({ kind: "process", id: "PX-01" });
    expect(parseItem("P3-02B")).toMatchObject({ kind: "process" });
    const md =
      "## P3\n\n**P3-A · AI**\n\n- [x] P3-02 · AI review help\n- [ ] P3-02b · AI help on Claude\n";
    expect(phaseTasks(md).map((t) => t.id)).toEqual(["P3-02", "P3-02b"]);
    expect(
      subphaseTasks(md)
        .get("P3-A")
        ?.map((t) => t.id),
    ).toEqual(["P3-02", "P3-02b"]);
    expect(ticked(md, "P3-02b")).toBe(false);
    expect(ticked(md.replace("[ ] P3-02b", "[x] P3-02b"), "P3-02b")).toBe(true);
    const file = "### P3-02b · AI help on Claude\n\n**Depends on:** P3-02a, P3-02.\n";
    const ctx = { phasesMd: md, phaseFiles: new Map([["P3", file]]), queuedBriefs: [] };
    expect(requirements(parseItem("P3-02b"), ctx).sort()).toEqual(["P3-02", "P3-02a"]);
  });

  it("reads the Depends on line of a task section, and nothing for an unknown task", () => {
    expect(dependsLine(P3, "P3-04")).toBe("P2-05 (uploads), P2-10 (plan restrictions).");
    expect(dependsLine(P3, "P3-99")).toBe("");
  });

  it("maps task IDs, 'Pn complete', 'all Pn tasks' and the queued brief to requirements", () => {
    const ctx = { ...ctxOf(PHASES), queuedBriefs: ["P3 brief"] };
    expect(requirements(parseItem("P3-04"), ctx).sort()).toEqual(["P2-05", "P2-10", "P3 brief"]);
    expect(requirements(parseItem("P3-01"), ctx)).toEqual(["P2 close", "P3 brief"]);
    expect(requirements(parseItem("P2-16"), ctx).sort()).toEqual([
      "P2-05",
      "P2-06",
      "P2-09",
      "P2-10",
      "P2-12",
      "P2-13",
      "P2-14",
    ]);
  });

  it("a sub-phase close needs its tasks but not phase hardening; a phase close needs every task and close", () => {
    const ctx = { ...ctxOf(PHASES), queuedBriefs: [] };
    expect(requirements(parseItem("P2-C close"), ctx).sort()).toEqual(["P2-12", "P2-13", "P2-14"]);
    const phase = requirements(parseItem("P2 close"), ctx);
    expect(phase).toEqual(expect.arrayContaining(["P2-16", "P2-B close", "P2-C close"]));
  });

  it("knows the sub-phase of each task from PHASES.md", () => {
    expect(
      subphaseTasks(PHASES)
        .get("P2-B")
        ?.map((t) => t.id),
    ).toEqual(["P2-09", "P2-10"]);
  });

  it("unmet lists only what isn't ticked on main", () => {
    const ctx = { ...ctxOf(PHASES), queuedBriefs: ["P3 brief"], done: ["P3 brief"] };
    expect(unmet(parseItem("P3-04"), ctx)).toEqual(["P2-10"]);
    expect(unmet(parseItem("P3-04"), { ...ctx, ...ctxOf(tick(PHASES, "P2-10")) })).toEqual([]);
  });
});

describe("[PX-01] what a lane does next", () => {
  const state = parseParallel(PARALLEL);

  it("starts the first ready item of its own queue", () => {
    expect(nextFor(state, "A", ctxOf(PHASES))).toEqual({ kind: "start", item: "P2-10" });
    expect(nextFor(state, "B", ctxOf(PHASES))).toEqual({ kind: "start", item: "P2-12" });
  });

  it("continues an open claim before anything else", () => {
    const s = parseParallel(addRow(PARALLEL, "Claims", ["P2-12", "B", "wip/P2-12", "t", "x"]));
    expect(nextFor(s, "B", ctxOf(PHASES))).toEqual({
      kind: "continue",
      item: "P2-12",
      branch: "wip/P2-12",
    });
  });

  it("skips an item the other lane claimed (fallback taken earlier)", () => {
    const s = parseParallel(addRow(PARALLEL, "Claims", ["P2-10", "B", "wip/P2-10", "t", "x"]));
    expect(nextFor(s, "A", ctxOf(PHASES))).toMatchObject({ kind: "start", item: "P2-14" });
  });

  it("skips ahead in its own lane when the next item waits on the other lane", () => {
    // Lane B: P2-12, P2-13 done; P2-C close waits for P2-14 (lane A); P3-11 needs only P1-12 and the P3 brief.
    const md = tick(PHASES, "P2-12", "P2-13");
    const s = parseParallel(setKey(PARALLEL, "Done", "PX-01, P3 brief"));
    expect(nextFor(s, "B", ctxOf(md))).toEqual({
      kind: "start",
      item: "P3-11",
      skipped: "P2-C close",
      waitingFor: ["P2-14"],
    });
  });

  it("falls back to the other lane's last ready unclaimed plain task, never a close or hardening", () => {
    // Lane A: everything up to P3-04 done; P3-09 waits for P3-08 (in no queue here, unticked).
    const md = tick(PHASES, "P2-10", "P2-B", "P2-14", "P3-04");
    const s = parseParallel(setKey(PARALLEL, "Done", "PX-01, P3 brief"));
    const n = nextFor(s, "A", ctxOf(md));
    expect(n).toMatchObject({
      kind: "fallback",
      item: "P3-11",
      from: "B",
      blockedOn: "P3-09",
      waitingFor: ["P3-08"],
    });
    expect(describeNext(n)).toMatch(/take P3-11 from lane B/);
  });

  it("is idle (with the reason) when nothing anywhere is ready", () => {
    const s = parseParallel(setKey(PARALLEL, "Done", "PX-01"));
    const queues = new Map(s.queues);
    queues.set("A", ["P3-09"]);
    queues.set("B", ["P3-14"]);
    const n = nextFor({ ...s, queues }, "A", ctxOf(PHASES));
    expect(n).toEqual({ kind: "idle", blockedOn: "P3-09", waitingFor: ["P3-08"] });
  });

  it("says finished when both queues are done", () => {
    const s = parseParallel(PARALLEL);
    const queues = new Map([
      ["A", ["P2-10"]],
      ["B", ["P2-12"]],
    ]);
    expect(nextFor({ ...s, queues }, "A", ctxOf(tick(PHASES, "P2-10", "P2-12")))).toEqual({
      kind: "finished",
    });
  });

  it("names a task branch after the item", () => {
    expect(branchFor("P2-12")).toBe("wip/P2-12");
    expect(branchFor("P2-B close")).toBe("wip/P2-B-close");
  });
});

describe("[P5-14] claiming an ad-hoc item that is in no queue (KI-249)", () => {
  const as = (id: "A" | "B", text = PARALLEL) => {
    const state = parseParallel(text);
    const me = state.lanes.find((l) => l.id === id);
    if (!me) throw new Error(`no lane ${id}`);
    return { user: me.developer, text, state, me, phasesMd: PHASES, phaseFiles };
  };
  const claimsAfter = (text: string) => parseParallel(text).claims;

  it("--adhoc claims the caller's own fu-<lane>-… or a fix-… item, on its branch, with its areas; the queues stay as they are", () => {
    const { text, message } = claimEdit("fu-A-p6low3", "scripts src/server/db", true)(as("A"));
    expect(claimsAfter(text)).toMatchObject([
      { item: "fu-A-p6low3", lane: "A", branch: "wip/fu-A-p6low3", areas: "scripts src/server/db" },
    ]);
    expect(parseParallel(text).queues).toEqual(parseParallel(PARALLEL).queues);
    expect(message).toBe("chore(parallel): lane A claims fu-A-p6low3");
    expect(claimsAfter(claimEdit("fix-rate-google", "", true)(as("B")).text)).toMatchObject([
      { item: "fix-rate-google", lane: "B", branch: "wip/fix-rate-google" },
    ]);
  });

  it("without --adhoc an unqueued item is still refused (a mistyped name), and the refusal names the option", () => {
    expect(() => claimEdit("fu-A-p6low3", "")(as("A"))).toThrow(/in no lane queue.*--adhoc/);
    // Never offered for a name --adhoc would refuse.
    expect(() => claimEdit("P2-99", "")(as("A"))).toThrow(
      /in no lane queue \(PARALLEL\.md "## Queues"\)$/,
    );
  });

  it("--adhoc refuses the other lane's item, a task, a close, a process item and a malformed name", () => {
    for (const bad of ["fu-B-x", "P2-99", "P9 close", "PX-09", "fu-A-", "fu-x", "fix", "fu-A-x|y"])
      expect(() => claimEdit(bad, "", true)(as("A")), bad).toThrow(/in no lane queue/);
  });

  it("refuses a `|` or a control character in the areas: either would break or forge a row of the Claims table", () => {
    for (const bad of [
      "src | B",
      "src\n| P2-12 | A |",
      "src\r",
      "src\tx",
      "src\u0000",
      "src\u0085",
    ])
      for (const item of ["P2-10", "fu-A-x"])
        expect(() => claimEdit(item, bad, true)(as("A")), JSON.stringify(bad)).toThrow(
          /can't hold/,
        );
    expect(
      claimsAfter(claimEdit("P2-10", "src/a* scripts, tests — e2e", false)(as("A")).text),
    ).toMatchObject([{ item: "P2-10", areas: "src/a* scripts, tests — e2e" }]);
  });

  it("--adhoc skips no other check: mode off, already done, claimed by the other lane, a queued item's owner and requirements", () => {
    const off = PARALLEL.replace("Mode: parallel", "Mode: off");
    expect(() => claimEdit("fix-x", "", true)(as("A", off))).toThrow(/mode is off/);
    const done = setKey(PARALLEL, "Done", "PX-01, fix-x");
    expect(() => claimEdit("fix-x", "", true)(as("A", done))).toThrow(/already done/);
    const taken = addRow(PARALLEL, "Claims", ["fix-x", "B", "wip/fix-x", "2026-12-24 05:00", "—"]);
    expect(() => claimEdit("fix-x", "", true)(as("A", taken))).toThrow(/claimed by lane B/);
    // My own claim again changes nothing.
    expect(claimEdit("fix-x", "", true)(as("B", taken)).text).toBe(taken);
    expect(() => claimEdit("P2-12", "", true)(as("A"))).toThrow(/belongs to lane B/);
  });
});

describe("[PX-01] Merge Steward findings", () => {
  const state = parseParallel(PARALLEL);
  const me = laneFor(state, "talha.syed");
  if (!me) throw new Error("lane");
  const base: StewardFacts = {
    me,
    state,
    myBranch: "wip/P2-10",
    myFiles: ["src/lib/plan-state.ts"],
    behindMain: 0,
    conflictsWithMain: [],
    others: [],
    mainMigrations: ["drizzle/0055_x.sql"],
    newIds: [],
    mainCi: "green",
    landing: false,
  };
  const levels = (f: StewardFacts) => stewardFindings(f).map((x) => `${x.level}: ${x.what}`);

  it("is clear when nothing overlaps", () => {
    expect(stewardFindings(base)).toEqual([]);
    expect(verdict([])).toBe("CLEAR");
  });

  it("blocks on a conflict with main and on a migration number main already used", () => {
    const f = { ...base, conflictsWithMain: ["src/a.ts"], myFiles: ["drizzle/0055_mine.sql"] };
    expect(levels(f)).toEqual([
      "block: wip/P2-10 conflicts with origin/main in src/a.ts",
      "block: migration number already used on main: drizzle/0055_mine.sql",
    ]);
    expect(verdict(stewardFindings(f))).toBe("BLOCKED");
  });

  it("being behind main warns while working and blocks a landing", () => {
    expect(levels({ ...base, behindMain: 2 })[0]).toMatch(/^warn: .*2 code commit\(s\) behind/);
    expect(levels({ ...base, behindMain: 2, landing: true })[0]).toMatch(/^block: /);
  });

  it("warns when both lanes add migrations or change the same lines; shared registries are only noted", () => {
    const f: StewardFacts = {
      ...base,
      myFiles: ["drizzle/0056_a.sql", "src/server/emails/registry.ts"],
      others: [
        {
          lane: "B",
          item: "P2-12",
          branch: "wip/P2-12",
          exists: true,
          files: ["drizzle/0056_b.sql", "src/server/emails/registry.ts"],
          conflictsWithMine: ["src/server/emails/registry.ts"],
          lastCommitHoursAgo: 1,
        },
      ],
    };
    expect(levels(f)).toEqual([
      "warn: wip/P2-10 and wip/P2-12 (lane B, P2-12) change the same lines in src/server/emails/registry.ts",
      "ok: both lanes touch shared files: src/server/emails/registry.ts",
      "warn: both lanes add migrations (0056 here, 0056 on wip/P2-12)",
    ]);
  });

  it("asks for a lock on a lock-required file and blocks when the other lane holds it", () => {
    expect(levels({ ...base, myFiles: ["package.json"] })).toEqual([
      "warn: package.json needs a lock (only one lane at a time)",
    ]);
    const locked = parseParallel(
      addRow(PARALLEL, "Shared-file locks", ["package.json", "B", "P2-12", "t"]),
    );
    expect(levels({ ...base, state: locked, myFiles: ["package.json"] })).toEqual([
      "block: package.json is locked by lane B (P2-12)",
    ]);
    const folder = parseParallel(
      addRow(PARALLEL, "Shared-file locks", ["tests/e2e/fixtures/", "A", "P2-10", "t"]),
    );
    expect(levels({ ...base, state: folder, myFiles: ["tests/e2e/fixtures/x.ts"] })).toEqual([]);
  });

  it("respects main RED, a staging freeze and the landing slot held by the other lane", () => {
    let text = setKey(PARALLEL, "Main", "RED by Badshah — deploy failed");
    text = setKey(text, "Staging", "frozen by Badshah since 2026-12-04 10:00 — P2-16 load test");
    text = setKey(text, "Landing", "P2-12 by Badshah since 2026-12-04 10:05");
    const s = parseParallel(text);
    expect(levels({ ...base, state: s })).toEqual([
      "warn: main is marked RED by Badshah — deploy failed",
      "warn: staging is frozen by Badshah since 2026-12-04 10:00 — P2-16 load test",
      "ok: landing slot: P2-12 by Badshah since 2026-12-04 10:05",
    ]);
    expect(
      stewardFindings({ ...base, state: s, landing: true }).every((x) => x.level === "block"),
    ).toBe(true);
  });

  it("my own slot, freeze or red mark doesn't block me", () => {
    let text = setKey(PARALLEL, "Landing", "P2-10 by talha.syed since t");
    text = setKey(text, "Staging", "frozen by talha.syed since t — smoke");
    expect(stewardFindings({ ...base, state: parseParallel(text), landing: true })).toEqual([]);
  });

  it("warns on a stale claim and on new IDs outside the lane's ranges", () => {
    const f: StewardFacts = {
      ...base,
      newIds: ["C-210", "C-310", "KI-145"],
      others: [
        {
          lane: "B",
          item: "P2-12",
          branch: "wip/P2-12",
          exists: true,
          files: [],
          conflictsWithMine: [],
          lastCommitHoursAgo: 30,
        },
      ],
    };
    expect(levels(f)).toEqual([
      "warn: lane B's claim P2-12 has had no push for 30 h",
      "warn: new IDs outside lane A's ranges: C-310, KI-145",
    ]);
    expect(inRanges("F-9", me.ranges)).toBe(true); // a prefix with no range is free
  });
});

describe("[PX-01] journal order (Drizzle skips an entry older than the last applied, KI-144)", () => {
  const e = (idx: number, when: number, name = "x"): JournalEntry => ({
    idx,
    when,
    tag: `${String(idx).padStart(4, "0")}_${name}`,
  });
  const snaps = (n: number) =>
    new Map<number, Snapshot>(
      Array.from({ length: n }, (_, i) => [
        i,
        { id: `s${String(i)}`, prevId: i ? `s${String(i - 1)}` : "0" },
      ]),
    );
  const sql = (entries: JournalEntry[]) => entries.map((x) => `${x.tag}.sql`);

  it("passes an ordered journal with matching files and chained snapshots", () => {
    const j = [e(0, 1), e(1, 2), e(2, 3)];
    expect(checkJournal(j, sql(j), snaps(3))).toEqual([]);
  });

  it("fails an entry older than the one before it (the lane that landed second didn't renumber)", () => {
    const j = [e(0, 1), e(1, 5), e(2, 3)];
    expect(checkJournal(j, sql(j), snaps(3))).toEqual([
      expect.stringMatching(/0002_x is older .* than 0001_x .*parallel:migrations/),
    ]);
  });

  it("fails a duplicate number, a missing or stray .sql and a broken snapshot chain", () => {
    const j = [e(0, 1), e(1, 2), { idx: 2, when: 3, tag: "0001_dup" }];
    const broken = snaps(3);
    broken.set(2, { id: "s2", prevId: "zz" });
    const problems = checkJournal(j, ["0000_x.sql", "0001_x.sql", "0009_stray.sql"], broken);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/0001_dup is entry 2/),
        "journal: 0001_dup.sql is missing",
        "journal: snapshot 0002 does not follow the previous one (prevId)",
        "journal: 0009_stray.sql has no journal entry",
      ]),
    );
  });
});

describe("[PX-01] renumbering a branch's migrations after main", () => {
  const e = (idx: number, when: number, name: string): JournalEntry => ({
    idx,
    when,
    tag: `${String(idx).padStart(4, "0")}_${name}`,
  });
  const main = [e(0, 1, "a"), e(1, 5, "theirs")];

  it("finds the branch's own entries by tag", () => {
    const head = [e(0, 1, "a"), e(1, 5, "theirs"), e(1, 3, "mine")];
    expect(ownEntries(main, head).map((x) => x.tag)).toEqual(["0001_mine"]);
    expect(nameOf("0057_p2_12_admin_shops")).toBe("p2_12_admin_shops");
  });

  it("needs renumbering when an own entry reuses a number or is older than main's newest", () => {
    expect(alreadyAfter(main, [...main, e(1, 3, "mine")])).toBe(false);
    expect(alreadyAfter(main, [...main, e(2, 3, "mine")])).toBe(false); // right number, older `when`
    expect(alreadyAfter(main, [e(0, 1, "a"), e(1, 3, "mine"), e(2, 5, "theirs")])).toBe(false); // own before main's
  });

  it("also counts orphan .sql files left when a rebase took main's drizzle/meta wholesale", () => {
    const baseSql = ["0000_a.sql", "0001_theirs.sql"];
    expect(ownMigrations(main, main, baseSql, [...baseSql, "0001_mine.sql"])).toEqual([
      "0001_mine",
    ]);
    const head = [...main, e(2, 3, "mine")];
    expect(ownMigrations(main, head, baseSql, [...baseSql, "0002_mine.sql"])).toEqual([
      "0002_mine",
    ]);
    expect(ownMigrations(main, main, baseSql, baseSql)).toEqual([]);
  });

  it("is already in order when own entries follow main with newer times", () => {
    expect(alreadyAfter(main, [...main, e(2, 6, "mine"), e(3, 7, "mine2")])).toBe(true);
    expect(alreadyAfter(main, main)).toBe(true);
  });

  it("[P4-A close] renumbers the branch's own drizzle/concurrent files with their migration, never main's (KI-144)", () => {
    const baseConcurrent = ["0127_fraud_flags_staff_idx.sql", "README.md"];
    const head = [
      ...baseConcurrent,
      "0127_moderation_items_status_idx.sql",
      "0127_moderation_reports_item_idx.sql",
      "0128_listing_strikes_idx.sql",
      "0099_untouched_idx.sql",
    ];
    const moved = [
      { oldTag: "0127_p4_04_moderation", newTag: "0129_p4_04_moderation" },
      { oldTag: "0128_p4_04_more", newTag: "0130_p4_04_more" },
    ];
    expect(concurrentRenames(moved, baseConcurrent, head)).toEqual([
      { from: "0127_moderation_items_status_idx.sql", to: "0129_moderation_items_status_idx.sql" },
      { from: "0127_moderation_reports_item_idx.sql", to: "0129_moderation_reports_item_idx.sql" },
      { from: "0128_listing_strikes_idx.sql", to: "0130_listing_strikes_idx.sql" },
    ]);
    // Read from the old numbers in one pass: 0127 → 0128 and 0128 → 0129 don't chain.
    expect(
      concurrentRenames(
        [
          { oldTag: "0127_x", newTag: "0128_x" },
          { oldTag: "0128_y", newTag: "0129_y" },
        ],
        [],
        ["0127_a_idx.sql", "0128_b_idx.sql"],
      ),
    ).toEqual([
      { from: "0127_a_idx.sql", to: "0128_a_idx.sql" },
      { from: "0128_b_idx.sql", to: "0129_b_idx.sql" },
    ]);
    expect(concurrentRenames(moved, baseConcurrent, baseConcurrent)).toEqual([]);
  });
});

describe("[PX-01] clear:check reads the lane block in parallel mode", () => {
  const progress = [
    "Baton: parallel mode (see progress/PARALLEL.md)",
    "- **Last updated:** 2026-12-02 22:00, talha.syed (old global line)",
    "## Lanes",
    "### Lane A · talha.syed",
    "- **Last updated:** 2026-12-04 18:00, talha.syed (checkpoint: P2-10 on `wip/P2-10` `ab31274`)",
    "### Lane B · Badshah",
    "- **Last updated:** 2026-12-03 19:00, Badshah (P2-12 on `wip/P2-12` `1234567`)",
    "## Status",
  ].join("\n");
  const facts = (over: Partial<ClearFacts> = {}): ClearFacts => ({
    today: "2026-12-04",
    branch: "wip/P2-10",
    dirty: [],
    stashes: 0,
    upstream: "origin/wip/P2-10",
    aheadOfUpstream: 0,
    mainAheadOfOrigin: 0,
    head: "ab31274",
    progress,
    sessionLog: "## 2026-12-04 (18:00) — lane A — checkpoint",
    phases: "**Updated: 4 Dec 2026, 18:00 IST, lane A.** …",
    parallel: PARALLEL,
    user: "talha.syed",
    ...over,
  });
  const failing = (f: ClearFacts) =>
    clearChecks(f)
      .filter((c) => !c.ok)
      .map((c) => c.name);

  it("passes on the own lane block even though the global line is old", () => {
    expect(failing(facts())).toEqual([]);
  });

  it("fails when the own block is stale or misses the branch HEAD, whatever the other block says", () => {
    expect(
      failing(
        facts({
          user: "Badshah",
          branch: "wip/P2-12",
          head: "1234567",
          upstream: "origin/wip/P2-12",
        }),
      ),
    ).toEqual(["lane B block of PROGRESS on origin/main updated today"]);
    expect(failing(facts({ head: "fffffff" }))).toEqual([
      "handoff names wip/P2-10 and its HEAD fffffff",
    ]);
  });

  it("fails clearly for a git name that matches no lane", () => {
    expect(failing(facts({ user: "stranger" }))).toEqual(["parallel mode: your lane"]);
  });

  it("serial mode is unchanged: the global line counts", () => {
    expect(failing(facts({ parallel: "" }))).toEqual(["PROGRESS on origin/main updated today"]);
  });

  it("laneBlock stops at the next heading", () => {
    expect(laneBlock(progress, "A")).not.toContain("Badshah (P2-12");
    expect(laneBlock(progress, "C")).toBe("");
  });
});

describe("[PX-01] the gate picks the task from a wip branch name", () => {
  const phases = "- [ ] P2-10 · Plan\n- [ ] P2-12 · Admin shops";
  it("uses commits first, then the branch, then the next unticked task", () => {
    expect(resolveTaskIds([], "feat(P2-12): x", phases, "wip/P2-12").source).toBe(
      "unpushed commits",
    );
    expect(resolveTaskIds([], "", phases, "wip/P2-12")).toEqual({
      ids: ["P2-12"],
      source: "branch wip/P2-12",
    });
    expect(resolveTaskIds([], "", phases, "wip/PX-01").ids).toEqual(["PX-01"]);
    expect(resolveTaskIds([], "", phases, "main").ids).toEqual(["P2-10"]);
  });
});

describe("[PX-01] keeping the local main in step without breaking a worktree that has it checked out (KI-304)", () => {
  const porcelain = [
    "worktree /home/dev/moz-reward",
    "HEAD c8c4d0ff98ed57b73ccd15cc28d972c50997bf82",
    "branch refs/heads/wip/P2-16-F",
    "",
    "worktree /home/dev/moz-main-B",
    "HEAD c8c4d0ff98ed57b73ccd15cc28d972c50997bf82",
    "branch refs/heads/main",
    "",
  ].join("\n");

  it("finds the worktree that has main checked out, and none when main is nowhere or only in a removed folder", () => {
    expect(mainWorktree(porcelain)).toBe("/home/dev/moz-main-B");
    expect(mainWorktree(porcelain.replace("refs/heads/main", "refs/heads/maintenance"))).toBeNull();
    expect(mainWorktree(porcelain.replace("branch refs/heads/main", "detached"))).toBeNull();
    expect(
      mainWorktree(
        porcelain.replace(
          "branch refs/heads/main",
          "branch refs/heads/main\nprunable gitdir file points to non-existent location",
        ),
      ),
    ).toBeNull();
    expect(mainWorktree("")).toBeNull();
  });

  it("does nothing when origin/main isn't a fast-forward of main", () => {
    expect(
      planMainSync({ onMain: true, ff: false, worktree: null, worktreeState: "dirty" }),
    ).toEqual({ kind: "none" });
    expect(
      planMainSync({ onMain: false, ff: false, worktree: "/w", worktreeState: "clean" }),
    ).toEqual({ kind: "none" });
  });

  it("merges in the current checkout when it is on main", () => {
    expect(
      planMainSync({ onMain: true, ff: true, worktree: null, worktreeState: "dirty" }),
    ).toEqual({
      kind: "merge-here",
    });
  });

  it("moves the bare ref only when no other worktree has main checked out", () => {
    expect(
      planMainSync({ onMain: false, ff: true, worktree: null, worktreeState: "dirty" }),
    ).toEqual({ kind: "update-ref" });
  });

  it("never moves another worktree's files: main is left alone and the worktree named, clean, dirty or unreadable (code review 8 Dec)", () => {
    // A clean worktree can still have a job running from it (H-88 run 5 ran from ~/moz-main-B): moving its files
    // mid-run would mix two commits, so the operator fast-forwards it when nothing runs there.
    expect(
      planMainSync({ onMain: false, ff: true, worktree: "/w", worktreeState: "clean" }),
    ).toEqual({
      kind: "skip-worktree",
      path: "/w",
      why: "behind",
    });
    expect(
      planMainSync({ onMain: false, ff: true, worktree: "/w", worktreeState: "dirty" }),
    ).toEqual({ kind: "skip-worktree", path: "/w", why: "dirty" });
    expect(
      planMainSync({ onMain: false, ff: true, worktree: "/w", worktreeState: "unreadable" }),
    ).toEqual({ kind: "skip-worktree", path: "/w", why: "unreadable" });
  });
});

describe("[PX-01] the other lane's overlap counts each branch's own work only, never main's (fu-B-steward)", () => {
  // A real throwaway repo: "main" plays origin/main. Changed lines are kept apart so unrelated hunks never touch.
  let dir = "";
  const saved: Record<string, string | undefined> = {};
  // A hook (pre-push) may export these; they would point git at the real repo instead of the throwaway one.
  const repoVars = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
  ];
  const id = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  const run = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      env: { ...process.env, ...id },
      encoding: "utf8",
    }).trim();
  const lines = (n: number, edit: Record<number, string> = {}) =>
    `${Array.from({ length: n }, (_, i) => edit[i] ?? `line ${String(i)}`).join("\n")}\n`;
  const commit = (branch: string, files: Record<string, string>, from?: string) => {
    run("checkout", "-q", ...(from ? ["-b", branch, from] : [branch]));
    for (const [f, text] of Object.entries(files)) writeFileSync(path.join(dir, f), text);
    run("add", "-A");
    run("commit", "-q", "-m", `${branch} change`);
  };

  beforeAll(() => {
    for (const v of repoVars) {
      saved[v] = process.env[v];
      Reflect.deleteProperty(process.env, v);
    }
    dir = mkdtempSync(path.join(tmpdir(), "moz-overlap-"));
    run("init", "-q", "-b", "main");
    for (const f of ["snapshot.json", "page.tsx", "mine.ts"])
      writeFileSync(path.join(dir, f), lines(30));
    run("add", "-A");
    run("commit", "-q", "-m", "base");
    // Lane A's group 3: changes snapshot.json and page.tsx, then stays un-rebased.
    commit(
      "theirs",
      { "snapshot.json": lines(30, { 5: "group 3" }), "page.tsx": lines(30, { 20: "group 3" }) },
      "main",
    );
    // Main gains lane A's group 4, which reworked the same lines (and more) in a squash merge.
    commit("main", {
      "snapshot.json": lines(30, { 5: "group 4", 25: "group 4" }),
      "page.tsx": lines(30, { 20: "group 4" }),
    });
    // My branch, rebased on main, touches only mine.ts.
    commit("mine", { "mine.ts": lines(30, { 10: "lane B" }) }, "main");
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const v of repoVars) if (saved[v] !== undefined) process.env[v] = saved[v];
  });

  it("reports no overlap when only main changed the files the behind branch also touched (13 Dec false positive)", () => {
    // The old measure (a plain merge of the two branches) sees main's group 4 on my side and calls it an overlap.
    const old = spawnSync(
      "git",
      ["merge-tree", "--write-tree", "--name-only", "--no-messages", "mine", "theirs"],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
    expect(old.stdout.split("\n").slice(1).filter(Boolean).sort()).toEqual([
      "page.tsx",
      "snapshot.json",
    ]);
    expect(laneOverlap("mine", "theirs", "main", dir)).toEqual([]);
  });

  it("codeBehind: a merge commit whose code the branch already has is not behind (C-313 false block, 23 Dec)", () => {
    // Lane B lands `landed` with --no-ff; my branch was stacked on that exact commit, so CI saw the same code.
    commit("landed", { "page.tsx": lines(30, { 20: "group 4", 9: "landed" }) }, "main");
    commit("stacked", { "mine.ts": lines(30, { 3: "stacked" }) }, "landed");
    run("checkout", "-q", "-b", "trunk", "main");
    writeFileSync(path.join(dir, "NOTES.md"), "docs only\n");
    run("add", "-A");
    run("commit", "-q", "-m", "claim");
    run("merge", "-q", "--no-ff", "-m", "merge: landed", "landed");
    expect(codeBehind("stacked", "trunk", dir)).toBe(0);
    // Main then takes real code: behind, even when my branch already contains the landing before it.
    commit("trunk", { "snapshot.json": lines(30, { 5: "group 4", 25: "group 4", 14: "new" }) });
    expect(codeBehind("stacked", "trunk", dir)).toBeGreaterThan(0);
    // Main undoing code my branch still has is a real difference too, and so is a conflict.
    run("checkout", "-q", "-b", "undone", "landed");
    run("revert", "--no-edit", "HEAD");
    expect(codeBehind("stacked", "undone", dir)).toBeGreaterThan(0);
    commit("clash", { "mine.ts": lines(30, { 3: "other" }) }, "landed");
    expect(codeBehind("stacked", "clash", dir)).toBeGreaterThan(0);
    // Unknown ref: never "up to date" by accident.
    expect(codeBehind("stacked", "no-such-ref", dir)).toBeGreaterThan(0);
  });

  it("still reports lines both branches change, whether the other branch is behind main or not", () => {
    commit("mine", { "page.tsx": lines(30, { 20: "group 4", 2: "lane B" }) });
    commit("theirs", { "page.tsx": lines(30, { 20: "group 3", 2: "lane A" }) });
    expect(laneOverlap("mine", "theirs", "main", dir)).toEqual(["page.tsx"]);
    commit("fresh", { "page.tsx": lines(30, { 20: "group 4", 2: "lane A again" }) }, "main");
    expect(laneOverlap("mine", "fresh", "main", dir)).toEqual(["page.tsx"]);
  });

  it("measures a behind branch that merges cleanly onto main by its own lines only", () => {
    // Behind main (from the base commit), touching a main-changed file on other lines, and my line in mine.ts.
    commit(
      "behind",
      { "snapshot.json": lines(30, { 15: "lane A" }), "mine.ts": lines(30, { 10: "lane A" }) },
      "main~1",
    );
    expect(laneOverlap("mine", "behind", "main", dir)).toEqual(["mine.ts"]);
  });

  it("reports nothing when both branches change different lines of one file", () => {
    commit("apart", { "mine.ts": lines(30, { 28: "far away" }) }, "main");
    expect(laneOverlap("mine", "apart", "main", dir)).toEqual([]);
  });
});
