import { describe, expect, it } from "vitest";
import { parseParallel } from "./lib/parallel";
import {
  type BranchReading,
  type CiReading,
  exitCode,
  expandBraces,
  formatWatch,
  globMatch,
  istParts,
  istTime,
  openWaits,
  untakenSignals,
  watch,
  type WatchFacts,
} from "./lib/parallel-watch";

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: two lanes, each with one claim; everything quiet unless a test changes it.
// ---------------------------------------------------------------------------------------------------------------

const NOW = istTime("2026-12-16 22:40") ?? 0;
const MIN = 60_000;
const HOUR = 60 * MIN;
const sec = (ms: number) => Math.round(ms / 1000);
const isoAgo = (ms: number) => new Date(NOW - ms).toISOString();

const SHA_A = "a1".repeat(20);
const SHA_B = "b2".repeat(20);
const SHA_MAIN = "c3".repeat(20);

const parallelMd = (o: {
  landing?: string;
  main?: string;
  staging?: string;
  claims?: string[];
  locks?: string[];
  queueA?: string;
  queueB?: string;
}) =>
  [
    "# PARALLEL",
    "",
    "Mode: parallel",
    `Landing: ${o.landing ?? "free"}`,
    `Main: ${o.main ?? "green"}`,
    `Staging: ${o.staging ?? "open"}`,
    "Done: PX-01",
    "",
    "## Lanes",
    "| Lane | Developer | Match | IDs |",
    "|---|---|---|---|",
    "| A | talha.syed | talha | C-200–299, KI-200–299 |",
    "| B | Badshah | badeshah | C-300–399, KI-300–399 |",
    "",
    "## Queues",
    `Lane A queue: ${o.queueA ?? "P5-07, P5-08, PX-04"}`,
    `Lane B queue: ${o.queueB ?? "P5-09, P5-10"}`,
    "",
    "## Claims",
    "| Item | Lane | Branch | Since | Areas |",
    "|---|---|---|---|---|",
    ...(o.claims ?? [
      "| P5-07 | A | wip/P5-07 | 2026-12-16 18:00 | src/server/ops/ scripts/backup* |",
      "| P5-09 | B | wip/P5-09 | 2026-12-16 17:00 | src/features/a11y/ |",
    ]),
    "",
    "## Shared-file locks",
    "| Path | Lane | Item | Since |",
    "|---|---|---|---|",
    ...(o.locks ?? ["| — | — | — | — |"]),
    "",
  ].join("\n");

const PHASES = [
  "## P5",
  "**P5-A · Hardening**",
  "- [x] P5-06 · Earlier",
  "- [ ] P5-07 · Security",
  "- [ ] P5-08 · Perf",
  "- [ ] P5-09 · A11y",
  "- [ ] P5-10 · Docs",
  "",
].join("\n");
const P5_FILE = [
  "### P5-07 · Security",
  "**Depends on:** P5-06",
  "### P5-08 · Perf",
  "**Depends on:** P5-06",
  "### P5-09 · A11y",
  "**Depends on:** P5-06",
  "### P5-10 · Docs",
  "**Depends on:** P5-09",
  "",
].join("\n");

const block = (lane: string, dev: string, lines: string[]) =>
  [`### Lane ${lane} · ${dev}`, ...lines].join("\n");
const progressMd = (a?: string[], b?: string[]) =>
  [
    "# PROGRESS",
    "",
    block(
      "A",
      "talha.syed",
      a ?? [
        "- **Last updated:** 2026-12-16 22:10 IST, talha.syed (checkpoint)",
        `- **Half-done:** \`wip/P5-07\` pushed at \`${SHA_A.slice(0, 8)}\`.`,
      ],
    ),
    "",
    block(
      "B",
      "Badshah",
      b ?? [
        "- **Last updated:** 2026-12-16 22:00 IST, Badshah (step)",
        `- **Half-done:** \`wip/P5-09\` at \`${SHA_B.slice(0, 8)}\`.`,
      ],
    ),
    "",
    "## Status",
    "",
  ].join("\n");

const signalsMd = (waiting: string[] = [], signals: string[] = []) =>
  [
    "# SIGNALS",
    "",
    "## Waiting on (one row per open dependency)",
    "| Since (IST) | Waiting lane | On lane | Needs | Unblocks | Status |",
    "|---|---|---|---|---|---|",
    ...waiting,
    "",
    "## Signals (a dependency is ready)",
    "| When (IST) | From | To | Ready | Where | Unblocks | Status |",
    "|---|---|---|---|---|---|---|",
    ...signals,
    "",
  ].join("\n");

const green = (sha: string, ago = 20 * MIN): CiReading => ({
  ok: true,
  run: {
    id: 101,
    status: "completed",
    conclusion: "success",
    headSha: sha,
    createdAt: isoAgo(ago),
  },
});
const red = (sha: string, ago: number): CiReading => ({
  ok: true,
  run: {
    id: 202,
    status: "completed",
    conclusion: "failure",
    headSha: sha,
    createdAt: isoAgo(ago),
  },
});

const reading = (o: Partial<BranchReading> & { branch: string }): BranchReading => ({
  head: o.branch === "wip/P5-07" ? SHA_A : SHA_B,
  committedAt: sec(NOW - 30 * MIN),
  files: [],
  added: [],
  ci: green(o.branch === "wip/P5-07" ? SHA_A : SHA_B),
  ...o,
});

const facts = (o: Partial<WatchFacts> & { parallel?: Parameters<typeof parallelMd>[0] } = {}) => {
  const { parallel, ...rest } = o;
  const base: WatchFacts = {
    now: NOW,
    caller: "A",
    state: parseParallel(parallelMd(parallel ?? {})),
    progress: progressMd(),
    signals: signalsMd(),
    phasesMd: PHASES,
    phaseFiles: new Map([["P5", P5_FILE]]),
    branches: new Map([
      ["wip/P5-07", reading({ branch: "wip/P5-07", files: ["src/server/ops/health.ts"] })],
      ["wip/P5-09", reading({ branch: "wip/P5-09", files: ["src/features/a11y/sweep.ts"] })],
    ]),
    overlaps: [],
    mainIds: new Set(["C-200", "C-300"]),
    mainMigrations: ["drizzle/0143_x.sql"],
    mainCi: green(SHA_MAIN),
    deploy: green(SHA_MAIN),
    deployPaused: "false",
    demoPushes: null,
    wip: [],
    fetchError: null,
  };
  return { ...base, ...rest };
};

const lines = (f: WatchFacts) => formatWatch(watch(f));
const laneLines = (f: WatchFacts, lane: string) =>
  watch(f)
    .lanes.find((l) => l.id === lane)
    ?.lines.map((l) => `${l.level}: ${l.text}`) ?? [];

// ---------------------------------------------------------------------------------------------------------------

describe("[PX-04] lane watch: helpers", () => {
  it("reads IST times and prints them back in IST whatever the machine's zone", () => {
    const t = istTime("2026-12-16 22:40");
    expect(t).toBe(Date.parse("2026-12-16T17:10:00Z"));
    expect(istParts(t ?? 0)).toEqual({ date: "2026-12-16", time: "22:40" });
    expect(istTime("yesterday")).toBeNull();
  });

  it("matches claim areas: folders, plain files, star globs and brace lists", () => {
    expect(globMatch("src/server/ops/", "src/server/ops/health.ts")).toBe(true);
    expect(globMatch("src/server/ops", "src/server/ops/health.ts")).toBe(true);
    expect(globMatch("src/server/op", "src/server/ops/health.ts")).toBe(false);
    expect(globMatch("scripts/backup*", "scripts/backup-pitr.test.ts")).toBe(true);
    expect(globMatch("scripts/*.test.ts", "scripts/lib/x.ts")).toBe(false);
    expect(expandBraces("scripts/synthetic-check{,.test}.ts")).toEqual([
      "scripts/synthetic-check.ts",
      "scripts/synthetic-check.test.ts",
    ]);
    expect(expandBraces("docs/{ARCHITECTURE.md §10,SECURITY.md}")).toEqual([
      "docs/ARCHITECTURE.md",
      "docs/SECURITY.md",
    ]);
  });

  it("reads open waits (answered or not) and untaken signals, newest first, by the last cell", () => {
    const s = signalsMd(
      [
        "| 2026-12-16 21:00 | B | A | P5-07 on main | P5-10 | |",
        "| 2026-12-16 20:00 | B | A | a lock | x | in progress (A) |",
        "| 2026-12-16 19:00 | A | B | old | x | done 19:30 |",
      ],
      [
        "| 2026-12-16 21:30 | B | A | **CI fix landed** | `ae5` | P5-08 | new |",
        "| 2026-12-16 21:20 | B | A | FYI | x | x | info |",
        "| 2026-12-16 21:10 | B | A | old one | x | x | taken 21:15 (A) |",
      ],
    );
    expect(openWaits(s).map((w) => [w.on, w.answered])).toEqual([
      ["A", false],
      ["A", true],
    ]);
    expect(untakenSignals(s).map((r) => [r.to, r.ready])).toEqual([["A", "**CI fix landed**"]]);
  });
});

describe("[PX-04] lane watch: quiet lanes", () => {
  it("reports OK for both lanes, main and staging when nothing is off, and exits 0", () => {
    const r = watch(facts());
    const out = formatWatch(r);
    expect(out.at(-1)).toBe("[watch] OK");
    expect(exitCode(r)).toBe(0);
    expect(out).toContain("Signals to post: none");
    expect(out).toContain("For the human: none");
    expect(out.filter((l) => /^ {2}(WATCH|ACT):/.test(l))).toEqual([]);
    expect(out[0]).toMatch(/^\[watch\] 22:40 IST — called by lane A$/);
  });
});

describe("[PX-04] lane watch: right item", () => {
  it("flags a claim taken ahead of an earlier ready item of the own queue (WATCH)", () => {
    const f = facts({
      parallel: {
        claims: [
          "| P5-08 | A | wip/P5-08 | 2026-12-16 18:00 | src/server/ops/ |",
          "| P5-09 | B | wip/P5-09 | 2026-12-16 17:00 | src/features/a11y/ |",
        ],
      },
      branches: new Map([["wip/P5-09", reading({ branch: "wip/P5-09" })]]),
    });
    expect(laneLines(f, "A").join("\n")).toMatch(/WATCH: P5-08: claimed ahead of ready P5-07/);
  });

  it("[P5-14] an ad-hoc item of the lane is fine outside the queues; any other unqueued claim is still a WATCH (KI-249)", () => {
    const claimed = (item: string) =>
      laneLines(
        facts({
          parallel: {
            claims: [`| ${item} | A | wip/${item} | 2026-12-16 18:00 | src/server/ops/ |`],
          },
          branches: new Map(),
        }),
        "A",
      ).join("\n");
    expect(claimed("fu-A-low3")).not.toMatch(/in no lane queue/);
    expect(claimed("fix-rate")).not.toMatch(/in no lane queue/);
    expect(claimed("fu-B-low3")).toMatch(/WATCH: fu-B-low3: in no lane queue/);
    expect(claimed("PX-09")).toMatch(/WATCH: PX-09: in no lane queue/);
  });

  it("acts when a claimed item's requirements are not on main", () => {
    const f = facts({
      parallel: {
        claims: [
          "| P5-07 | A | wip/P5-07 | 2026-12-16 18:00 | src/server/ops/ |",
          "| P5-10 | B | wip/P5-10 | 2026-12-16 17:00 | docs/ |",
        ],
      },
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07" })],
        ["wip/P5-10", reading({ branch: "wip/P5-10", head: SHA_B })],
      ]),
    });
    expect(laneLines(f, "B").join("\n")).toMatch(/ACT: P5-10: claimed before P5-09 is on main/);
    expect(exitCode(watch(f))).toBe(2);
  });

  it("names the next item of a lane without a claim, and a wait it never posted", () => {
    const f = facts({
      parallel: {
        claims: ["| P5-07 | A | wip/P5-07 | 2026-12-16 18:00 | src/server/ops/ |"],
        queueA: "P5-07",
        queueB: "P5-10",
      },
    });
    const b = laneLines(f, "B").join("\n");
    expect(b).toMatch(/OK: no claim; next: nothing startable: P5-10 waits for P5-09/);
    expect(b).toMatch(/WATCH: idle on P5-10 with no Waiting-on row in SIGNALS/);
  });

  it("asks for `parallel done` when a claimed item is already ticked on main", () => {
    const f = facts({ phasesMd: PHASES.replace("- [ ] P5-09", "- [x] P5-09") });
    expect(laneLines(f, "B").join("\n")).toMatch(/WATCH: P5-09 is done on main but still claimed/);
  });

  it("flags a recently active wip branch nobody claimed, ignoring merged, debug and old ones", () => {
    const f = facts({
      wip: [
        {
          branch: "wip/fu-B-x",
          committedAt: sec(NOW - 40 * MIN),
          author: "Syedbadeshah76",
          merged: false,
        },
        {
          branch: "wip/dbg-flake",
          committedAt: sec(NOW - 10 * MIN),
          author: "talha.syed",
          merged: false,
        },
        {
          branch: "wip/P5-06",
          committedAt: sec(NOW - 10 * MIN),
          author: "talha.syed",
          merged: true,
        },
        {
          branch: "wip/old",
          committedAt: sec(NOW - 9 * HOUR),
          author: "talha.syed",
          merged: false,
        },
      ],
    });
    expect(laneLines(f, "B").join("\n")).toMatch(
      /WATCH: wip\/fu-B-x has a commit 40 min ago but no claim/,
    );
    expect(laneLines(f, "A").join("\n")).not.toMatch(/no claim \(/);
  });
});

describe("[PX-04] lane watch: alive and saved", () => {
  it("flags a block that doesn't name the pushed HEAD, and signals it to the other lane only", () => {
    const f = facts({
      progress: progressMd(undefined, ["- **Last updated:** 2026-12-16 22:00 IST, B"]),
    });
    expect(laneLines(f, "B").join("\n")).toContain(
      `WATCH: P5-09: lane block doesn't name the pushed HEAD ${SHA_B.slice(0, 7)}`,
    );
    expect(lines(f)).toContain(
      `- to lane B: P5-09: lane block doesn't name the pushed HEAD ${SHA_B.slice(0, 7)} of wip/P5-09`,
    );
    const own = facts({ caller: "B", progress: f.progress });
    expect(lines(own)).toContain("Signals to post: none");
  });

  it("flags no push for 3 h, a claim never pushed, a stale block and a paused lane", () => {
    const f = facts({
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07", committedAt: sec(NOW - 4 * HOUR) })],
      ]),
      progress: progressMd(undefined, [
        "- **Last updated:** 2026-12-15 23:00 IST, Badshah (paused: usage limit until 01:30 IST)",
      ]),
    });
    const a = laneLines(f, "A").join("\n");
    const b = laneLines(f, "B").join("\n");
    expect(a).toMatch(/WATCH: P5-07: no push for 4 h \(unpushed work\?\)/);
    expect(b).toMatch(/WATCH: P5-09: claimed 5\.7 h ago, wip\/P5-09 not on origin/);
    expect(b).toMatch(/WATCH: lane block last updated 2026-12-15 23:00/);
    expect(b).toMatch(/WATCH: paused \(usage limit\) until 01:30 IST, past by 21 h/);
  });

  it("counts quiet time from the claim when the branch is older than the claim (a re-claimed close branch)", () => {
    const f = facts({
      parallel: {
        claims: [
          "| P5-07 | A | wip/P5-07 | 2026-12-16 22:17 | src/server/ops/ |",
          "| P5-09 | B | wip/P5-09 | 2026-12-16 17:00 | src/features/a11y/ |",
        ],
      },
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07", committedAt: sec(NOW - 14 * HOUR) })],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
    });
    expect(laneLines(f, "A").join("\n")).not.toMatch(/no push/);
    expect(watch(f).lanes[0]?.head).toMatch(/pushed 14 h ago/);
  });

  it("treats a backticked file name without a folder as named in the block", () => {
    const f = facts({
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07", files: [".env.example"] })],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
      progress: progressMd([
        "- **Last updated:** 2026-12-16 22:10 IST, talha.syed",
        `- **Half-done:** \`wip/P5-07\` at \`${SHA_A.slice(0, 8)}\`; outside: \`.env.example\`.`,
      ]),
    });
    expect(lines(f).join("\n")).not.toMatch(/JUDGE/);
  });

  it("puts a claim with no push for 24 h in front of the human", () => {
    const f = facts({
      parallel: {
        claims: [
          "| P5-07 | A | wip/P5-07 | 2026-12-16 18:00 | src/server/ops/ |",
          "| P5-09 | B | wip/P5-09 | 2026-12-15 10:00 | src/features/a11y/ |",
        ],
      },
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07" })],
        ["wip/P5-09", reading({ branch: "wip/P5-09", committedAt: sec(NOW - 30 * HOUR) })],
      ]),
    });
    expect(lines(f).join("\n")).toMatch(
      /For the human: lane B's claim P5-09 has had no push for 30 h: keep it claimed\?/,
    );
  });
});

describe("[PX-04] lane watch: CI", () => {
  const withCi = (ci: CiReading) =>
    facts({
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07" })],
        ["wip/P5-09", reading({ branch: "wip/P5-09", ci })],
      ]),
    });

  it("acts on a wip CI red for over an hour, watches a fresh red one, notes a running one", () => {
    expect(laneLines(withCi(red(SHA_B, 2 * HOUR)), "B").join("\n")).toMatch(
      /ACT: P5-09: CI 202 red on HEAD b2b2b2b for 2 h/,
    );
    expect(exitCode(watch(withCi(red(SHA_B, 2 * HOUR))))).toBe(2);
    expect(laneLines(withCi(red(SHA_B, 20 * MIN)), "B").join("\n")).toMatch(
      /WATCH: P5-09: CI 202 red on HEAD b2b2b2b \(20 min\)/,
    );
    const running = withCi({
      ok: true,
      run: {
        id: 303,
        status: "in_progress",
        conclusion: "",
        headSha: SHA_B,
        createdAt: isoAgo(5 * MIN),
      },
    });
    expect(watch(running).lanes[1]?.head).toMatch(/CI 303 running/);
    expect(laneLines(running, "B").filter((l) => !l.startsWith("OK"))).toEqual([]);
  });

  it("says when the newest run isn't for the HEAD, or was cancelled", () => {
    expect(laneLines(withCi(green(SHA_A)), "B").join("\n")).toMatch(
      /WATCH: P5-09: newest CI run 101 is for a1a1a1a, not HEAD b2b2b2b/,
    );
    const cancelled: CiReading = {
      ok: true,
      run: {
        id: 404,
        status: "completed",
        conclusion: "cancelled",
        headSha: SHA_B,
        createdAt: isoAgo(HOUR),
      },
    };
    expect(laneLines(withCi(cancelled), "B").join("\n")).toMatch(/WATCH: P5-09: CI 404 cancelled/);
  });

  it("turns a gh failure (rate limit, offline) into a 'could not read' line, never a crash", () => {
    const f = facts({
      ...withCi({ ok: false, error: "API rate limit exceeded" }),
      mainCi: { ok: false, error: "offline" },
      deploy: { ok: false, error: "offline" },
      deployPaused: { error: "offline" },
      fetchError: "Could not resolve host: github.com",
    });
    const out = lines(f).join("\n");
    expect(out).toMatch(
      /WATCH: P5-09: could not read CI for wip\/P5-09 \(API rate limit exceeded\)/,
    );
    expect(out).toMatch(/WATCH: could not read main's CI \(offline\)/);
    expect(out).toMatch(/WATCH: could not read the latest Deploy run \(offline\)/);
    expect(out).toMatch(/WATCH: could not read STAGING_DEPLOY_PAUSED \(offline\)/);
    expect(out).toMatch(/WATCH: could not fetch origin \(Could not resolve host: github.com\)/);
  });
});

describe("[PX-04] lane watch: main, slot, staging, demo", () => {
  it("acts when main's push CI or the Deploy is red while PARALLEL.md still says green", () => {
    const f = facts({ mainCi: red(SHA_MAIN, 10 * MIN), deploy: red(SHA_MAIN, 5 * MIN) });
    const main = watch(f)
      .main.lines.map((l) => `${l.level}: ${l.text}`)
      .join("\n");
    expect(main).toMatch(/ACT: main CI 202 red on c3c3c3c/);
    expect(main).toMatch(/ACT: Deploy 202 failed on c3c3c3c/);
    const marked = facts({
      mainCi: red(SHA_MAIN, 10 * MIN),
      parallel: { main: "RED by Badshah — e2e" },
    });
    const m2 = watch(marked)
      .main.lines.map((l) => `${l.level}: ${l.text}`)
      .join("\n");
    expect(m2).toMatch(/WATCH: main marked RED by Badshah — e2e/);
    expect(m2).not.toMatch(/ACT/);
  });

  it("watches a landing slot held over 2 h and a staging freeze over 1 h", () => {
    const f = facts({
      parallel: {
        landing: "P5-09 by Badshah since 2026-12-16 20:00",
        staging: "frozen by talha.syed since 2026-12-16 21:00 — smoke",
      },
    });
    const out = lines(f).join("\n");
    expect(out).toMatch(/WATCH: landing slot held 2\.7 h: P5-09 by Badshah/);
    expect(out).toMatch(/WATCH: staging frozen 1\.7 h: frozen by talha\.syed/);
    expect(out).toMatch(/- to lane B: landing slot held 2\.7 h/);
  });

  it("acts on a push to main or a running Deploy during a demo, and on the pause variable out of step", () => {
    const demo =
      "frozen by talha.syed since 2026-12-16 22:00 — DEMO (green main c3c3c3c3c3c3): client";
    const f = facts({
      parallel: { staging: demo },
      deployPaused: "true",
      demoPushes: 1,
      deploy: {
        ok: true,
        run: {
          id: 9,
          status: "in_progress",
          conclusion: "",
          headSha: SHA_MAIN,
          createdAt: isoAgo(MIN),
        },
      },
    });
    const out = lines(f).join("\n");
    expect(out).toMatch(/WATCH: DEMO on/);
    expect(out).toMatch(/ACT: 1 code commit\(s\) pushed to main during the demo/);
    expect(out).toMatch(/ACT: Deploy 9 running during the demo/);
    const off = facts({
      deployPaused: "true",
      signals: signalsMd([], ["| 2026-12-16 21:00 | B | A | **DEMO over** | x | x | info |"]),
    });
    expect(lines(off).join("\n")).toMatch(
      /ACT: STAGING_DEPLOY_PAUSED is true but staging isn't DEMO: lane B re-runs `pnpm parallel demo end`/,
    );
    const on = facts({ parallel: { staging: demo }, deployPaused: "false" });
    expect(lines(on).join("\n")).toMatch(
      /ACT: staging is DEMO but STAGING_DEPLOY_PAUSED isn't true/,
    );
  });
});

describe("[PX-04] lane watch: rule slips on a wip branch", () => {
  const branchA = (o: Partial<BranchReading>) =>
    facts({
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07", ...o })],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
    });

  it("acts on progress files or a PHASES tick on a wip branch", () => {
    const f = branchA({
      files: ["progress/PROGRESS.md", "docs/PHASES.md", "src/server/ops/a.ts"],
      added: [{ file: "docs/PHASES.md", line: "- [x] P5-07 · Security" }],
    });
    const a = laneLines(f, "A").join("\n");
    expect(a).toMatch(/ACT: P5-07: wip\/P5-07 changes progress\/PROGRESS\.md/);
    expect(a).toMatch(/ACT: P5-07: wip\/P5-07 ticks PHASES\.md \(P5-07\)/);
  });

  it("acts on a lock-required file changed without the lane's lock, or under the other lane's", () => {
    const f = facts({
      parallel: { locks: ["| playwright.config.ts | B | P5-09 | 2026-12-16 20:00 |"] },
      branches: new Map([
        [
          "wip/P5-07",
          reading({ branch: "wip/P5-07", files: ["package.json", "playwright.config.ts"] }),
        ],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
    });
    const a = laneLines(f, "A").join("\n");
    expect(a).toMatch(/ACT: P5-07: changes package\.json without a lock/);
    expect(a).toMatch(/ACT: P5-07: changes playwright\.config\.ts, locked by lane B \(P5-09\)/);
  });

  it("watches a lock whose item nobody claims", () => {
    const f = facts({ parallel: { locks: ["| CLAUDE.md | A | P5-12 | 2026-12-16 20:00 |"] } });
    expect(lines(f).join("\n")).toMatch(
      /WATCH: lock CLAUDE\.md held by lane A for P5-12, which isn't claimed/,
    );
  });

  it("acts on a new ID outside the lane's ranges, not on one inside or already on main", () => {
    const f = branchA({
      files: ["progress/KNOWN_ISSUES.md"],
      added: [
        { file: "progress/KNOWN_ISSUES.md", line: "## KI-310 · new" },
        { file: "progress/KNOWN_ISSUES.md", line: "## KI-210 · new, see C-300" },
      ],
    });
    const a = laneLines(f, "A").join("\n");
    expect(a).toMatch(/ACT: P5-07: new IDs outside lane A's ranges: KI-310/);
    expect(a).not.toMatch(/KI-210|C-300/);
  });
});

describe("[PX-04] lane watch: collisions and scope", () => {
  it("warns both lanes about same-line overlaps and both adding migrations, and a number main already has", () => {
    const f = facts({
      branches: new Map([
        [
          "wip/P5-07",
          reading({ branch: "wip/P5-07", files: ["drizzle/0143_mine.sql", "src/server/ops/x.ts"] }),
        ],
        ["wip/P5-09", reading({ branch: "wip/P5-09", files: ["drizzle/0144_theirs.sql"] })],
      ]),
      overlaps: [{ a: "wip/P5-07", b: "wip/P5-09", files: ["src/lib/env.ts"] }],
    });
    const a = laneLines(f, "A").join("\n");
    const b = laneLines(f, "B").join("\n");
    expect(a).toMatch(/WATCH: P5-07: same lines as wip\/P5-09 \(lane B\) in src\/lib\/env\.ts/);
    expect(b).toMatch(/WATCH: P5-09: same lines as wip\/P5-07 \(lane A\) in src\/lib\/env\.ts/);
    expect(a).toMatch(/WATCH: P5-07: both lanes add migrations \(0143 here, 0144 on wip\/P5-09\)/);
    expect(a).toMatch(/WATCH: P5-07: migration 0143 is already used on main/);
    expect(lines(f)).toContain(
      "- to lane B: P5-09: same lines as wip/P5-07 (lane A) in src/lib/env.ts: second lander resolves",
    );
  });

  it("asks for a judgement on files outside the claimed areas, unless the lane block names them", () => {
    const f = facts({
      branches: new Map([
        [
          "wip/P5-07",
          reading({
            branch: "wip/P5-07",
            files: [
              "src/server/ops/x.ts",
              "scripts/backup-pitr.ts",
              "src/lib/other.ts",
              "progress/DECISIONS.md",
            ],
          }),
        ],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
    });
    const out = lines(f).join("\n");
    expect(out).toMatch(
      /JUDGE: lane A P5-07: 1 file\(s\) outside the claimed areas \(src\/lib\/other\.ts\)/,
    );
    expect(formatWatch(watch(f)).at(-1)).toBe(
      "[watch] WATCH 1 · JUDGE 1 (run the lane-watcher agent)",
    );
    const named = facts({
      ...f,
      progress: progressMd([
        "- **Last updated:** 2026-12-16 22:10 IST, talha.syed",
        `- **Half-done:** \`wip/P5-07\` at \`${SHA_A.slice(0, 8)}\`. Outside the areas: \`src/lib/{other,more}.ts\`.`,
      ]),
    });
    expect(lines(named).join("\n")).not.toMatch(/JUDGE/);
  });

  it("asks for a judgement when a branch touches the other lane's claimed areas; skips 'see the brief'", () => {
    const f = facts({
      parallel: {
        claims: [
          "| P5-07 | A | wip/P5-07 | 2026-12-16 18:00 | src/server/ |",
          "| P5-09 | B | wip/P5-09 | 2026-12-16 17:00 | see the task's brief |",
        ],
      },
      branches: new Map([
        ["wip/P5-07", reading({ branch: "wip/P5-07", files: ["src/features/a11y/sweep.ts"] })],
        [
          "wip/P5-09",
          reading({ branch: "wip/P5-09", files: ["src/features/a11y/sweep.ts", "x/y.ts"] }),
        ],
      ]),
    });
    const out = lines(f).join("\n");
    expect(out).not.toMatch(/JUDGE: lane B/);
    const g = facts({
      branches: new Map([
        [
          "wip/P5-07",
          reading({
            branch: "wip/P5-07",
            files: ["src/server/ops/x.ts", "src/features/a11y/sweep.ts"],
          }),
        ],
        ["wip/P5-09", reading({ branch: "wip/P5-09" })],
      ]),
    });
    expect(lines(g).join("\n")).toMatch(
      /JUDGE: lane A P5-07: 1 file\(s\) in lane B's claimed areas \(src\/features\/a11y\/sweep\.ts\)/,
    );
  });
});

describe("[PX-04] lane watch: SIGNALS", () => {
  it("acts on an unanswered wait older than 30 min, watches an answered one and an untaken signal", () => {
    const f = facts({
      signals: signalsMd(
        [
          "| 2026-12-16 21:00 | B | A | **P5-07 on main** | P5-10 | |",
          "| 2026-12-16 22:30 | B | A | fresh | x | |",
          "| 2026-12-16 20:00 | A | B | a lock | x | in progress (B) |",
        ],
        ["| 2026-12-16 21:30 | A | B | **P5-07 landed** | `abc` | rebase | new |"],
      ),
    });
    const a = laneLines(f, "A").join("\n");
    const b = laneLines(f, "B").join("\n");
    expect(a).toMatch(
      /ACT: unanswered wait from lane B since 21:00 \(1\.7 h\): \*\*P5-07 on main\*\*/,
    );
    expect(a).not.toMatch(/fresh/);
    expect(b).toMatch(
      /WATCH: open wait from lane A since 20:00 \(2\.7 h\, answered: in progress \(B\)\)/,
    );
    expect(b).toMatch(
      /WATCH: untaken signal from lane A at 21:30 \(1\.2 h\): \*\*P5-07 landed\*\*/,
    );
  });
});

describe("[PX-04] lane watch: verdict line", () => {
  it("counts ACT lines first, then WATCH, and exits 2 only on ACT", () => {
    const watchOnly = facts({
      parallel: { staging: "frozen by talha.syed since 2026-12-16 20:00 — smoke" },
    });
    expect(formatWatch(watch(watchOnly)).at(-1)).toBe("[watch] WATCH 1");
    expect(exitCode(watch(watchOnly))).toBe(0);
    const act = facts({ mainCi: red(SHA_MAIN, 10 * MIN) });
    expect(formatWatch(watch(act)).at(-1)).toBe("[watch] ACT 1");
    expect(exitCode(watch(act))).toBe(2);
  });
});
