import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  activeRun,
  DEMO_VAR,
  type DemoDeps,
  type DemoFiles,
  demoEnd,
  demoGreenSha,
  demoStagingValue,
  demoStart,
  greenMain,
  prependSignal,
} from "./lib/demo";
import { freezeCheck } from "./lib/gate-staging";
import { isDemo, parseParallel, type StewardFacts, stewardFindings } from "./lib/parallel";

const root = path.resolve(import.meta.dirname, "..");
const GREEN = "a".repeat(40);
const NEWER = "b".repeat(40);

const parallelMd = (staging: string, mode = "parallel"): string =>
  [
    "# PARALLEL",
    "",
    `Mode: ${mode}`,
    "Landing: free",
    "Main: green",
    `Staging: ${staging}`,
    "Done: PX-01",
    "",
    "## Lanes",
    "| Lane | Developer | Match | IDs |",
    "|---|---|---|---|",
    "| A | talha.syed | talha | C-200–299 |",
    "| B | Badshah | badeshah | C-300–399 |",
    "",
    "## Queues",
    "Lane A queue: PX-03",
    "Lane B queue: P4-06",
    "",
  ].join("\n");

const SIGNALS = [
  "# SIGNALS",
  "",
  "## Waiting on",
  "| Since (IST) | Waiting lane | On lane | Needs | Unblocks | Status |",
  "|---|---|---|---|---|---|",
  "| 2026-12-10 13:56 | B | A | brief | P4-06 | open |",
  "",
  "## Signals (a dependency is ready)",
  "| When (IST) | From | To | Ready | Where | Unblocks | Status |",
  "|---|---|---|---|---|---|---|",
  "| 2026-12-10 16:10 | B | A | old row | x | y | taken |",
  "",
].join("\n");

type GhReply = { code?: number; out?: string; err?: string };

/** A fake world: gh answers by command, commits land in `files`, every gh call and line said is recorded. */
function world(o: {
  staging?: string;
  mode?: string;
  user?: string;
  deploys?: object[];
  ci?: object[];
  ghFails?: string; // the first gh arg whose call fails ("variable", "run", "workflow")
  health?: number | null;
}) {
  const files: DemoFiles = {
    parallel: parallelMd(o.staging ?? "open", o.mode),
    signals: SIGNALS,
  };
  const calls: string[][] = [];
  const said: string[] = [];
  let commits = 0;
  const reply = (args: readonly string[]): GhReply => {
    if (o.ghFails && args[0] === o.ghFails) return { code: 1, err: "HTTP 403" };
    if (args[0] === "run" && args.includes("deploy.yml"))
      return { out: JSON.stringify(o.deploys ?? []) };
    if (args[0] === "run" && args.includes("CI"))
      return {
        out: JSON.stringify(
          o.ci ?? [
            {
              databaseId: 1,
              headSha: GREEN,
              status: "completed",
              conclusion: "success",
              updatedAt: "2026-12-10T10:00:00Z",
            },
          ],
        ),
      };
    return {};
  };
  const deps: DemoDeps = {
    user: o.user ?? "talha.syed",
    gh: (args) => {
      calls.push([...args]);
      const r = reply(args);
      return { code: r.code ?? 0, out: r.out ?? "", err: r.err ?? "" };
    },
    read: () => ({ ...files }),
    commit: (edit) => {
      const next = edit({ ...files });
      if (next.parallel === files.parallel && next.signals === files.signals) return;
      files.parallel = next.parallel;
      files.signals = next.signals;
      commits++;
    },
    now: () => "2026-12-10 17:00",
    health: () => Promise.resolve(o.health === undefined ? 200 : o.health),
    say: (line) => said.push(line),
  };
  return {
    deps,
    files,
    calls,
    said,
    commits: () => commits,
    varSets: () =>
      calls.filter((c) => c[0] === "variable" && c[1] === "set").map((c) => c.slice(2).join(" ")),
  };
}

describe("[PX-03] demo freeze: pure helpers", () => {
  it("a DEMO staging value round-trips the green main SHA and is told apart from an ordinary freeze", () => {
    const v = demoStagingValue({
      developer: "talha.syed",
      since: "2026-12-10 17:00",
      greenSha: GREEN,
      why: "client call",
    });
    expect(v).toMatch(/^frozen by talha\.syed since 2026-12-10 17:00 — DEMO/);
    expect(isDemo(v)).toBe(true);
    expect(demoGreenSha(v)).toBe(GREEN.slice(0, 12));
    expect(isDemo("frozen by Badshah since t — P2-16 gate")).toBe(false);
    expect(isDemo("open")).toBe(false);
    expect(
      demoGreenSha(demoStagingValue({ developer: "x", since: "t", greenSha: null, why: "w" })),
    ).toBeNull();
  });

  it("a signal row goes to the top of the Signals table; the Waiting-on table is untouched", () => {
    const out = prependSignal(SIGNALS, ["2026-12-10 17:00", "A", "B", "DEMO", "s", "—", "new"]);
    const lines = out.split("\n");
    const sep = lines.findIndex((l, i) => i > 8 && l.startsWith("|---|---|---|---|---|---|---|"));
    expect(lines[sep + 1]).toBe("| 2026-12-10 17:00 | A | B | DEMO | s | — | new |");
    expect(lines[sep + 2]).toMatch(/old row/);
    expect(out.split("\n").filter((l) => l.includes("| open |"))).toHaveLength(1);
    expect(() => prependSignal("# nothing", ["x"])).toThrow(/Signals/);
  });

  it("an active Deploy run is any run not completed; the newest green main CI and a running one are found", () => {
    expect(activeRun("[]")).toBeNull();
    expect(
      activeRun(
        JSON.stringify([
          { databaseId: 3, status: "completed", conclusion: "skipped" },
          { databaseId: 2, status: "queued", conclusion: null },
        ]),
      ),
    ).toEqual({ id: 2, status: "queued" });
    expect(activeRun("not json")).toEqual({ id: 0, status: "unreadable" });
    const ci = greenMain(
      JSON.stringify([
        { databaseId: 9, headSha: NEWER, status: "in_progress", conclusion: "" },
        { databaseId: 8, headSha: "c".repeat(40), status: "completed", conclusion: "failure" },
        { databaseId: 7, headSha: GREEN, status: "completed", conclusion: "success" },
      ]),
    );
    expect(ci).toEqual({ green: GREEN, running: 9 });
    expect(greenMain("[]")).toEqual({ green: null, running: null });
  });
});

describe("[PX-03] pnpm parallel demo start", () => {
  it("pauses staging deploys, freezes staging as a DEMO and tells the other lane, in one commit", async () => {
    const w = world({});
    expect(await demoStart(w.deps, "client call")).toBe(0);
    expect(w.varSets()).toEqual([`${DEMO_VAR} --body true`]);
    expect(w.commits()).toBe(1);
    const staging = parseParallel(w.files.parallel).staging;
    expect(isDemo(staging)).toBe(true);
    expect(staging).toContain("talha.syed");
    expect(staging).toContain("client call");
    expect(demoGreenSha(staging)).toBe(GREEN.slice(0, 12));
    expect(w.files.signals).toMatch(/\| 2026-12-10 17:00 \| A \| B \| \*\*DEMO — stop now\.\*\*/);
    expect(w.said.join("\n")).toMatch(/live 200 · ready 200 · worker 200/);
  });

  it("refuses while a Deploy run is in progress: deploys stay paused, nothing is committed", async () => {
    const w = world({ deploys: [{ databaseId: 42, status: "in_progress", conclusion: null }] });
    expect(await demoStart(w.deps, "client call")).toBe(1);
    expect(w.varSets()).toEqual([`${DEMO_VAR} --body true`]);
    expect(w.commits()).toBe(0);
    expect(w.said.join("\n")).toMatch(/Deploy run 42 is in_progress.*demo start.*again/s);
  });

  it("refuses when the Deploy runs can't be read (unknown is not safe)", async () => {
    const w = world({});
    w.deps.gh = (args) =>
      args[0] === "run" ? { code: 1, out: "", err: "boom" } : { code: 0, out: "", err: "" };
    expect(await demoStart(w.deps, "x")).toBe(1);
    expect(w.commits()).toBe(0);
  });

  it("is idempotent: a second start re-sets the pause and commits nothing new", async () => {
    const w = world({});
    await demoStart(w.deps, "client call");
    const before = { ...w.files };
    expect(await demoStart(w.deps, "client call")).toBe(0);
    expect(w.commits()).toBe(1);
    expect(w.files).toEqual(before);
    expect(w.varSets()).toHaveLength(2);
    expect(w.said.join("\n")).toMatch(/already on/);
  });

  it("refuses over another freeze (a gate or smoke is using staging) and touches nothing", async () => {
    const w = world({ staging: "frozen by Badshah since 2026-12-10 16:00 — P4 smoke" });
    expect(await demoStart(w.deps, "client call")).toBe(1);
    expect(w.calls).toEqual([]);
    expect(w.commits()).toBe(0);
    expect(w.said.join("\n")).toMatch(/Badshah.*staging open/s);
  });

  it("refuses without a reason, when parallel mode is off, or for a git user in no lane", async () => {
    expect(await demoStart(world({}).deps, " ")).toBe(1);
    expect(await demoStart(world({ mode: "off" }).deps, "x")).toBe(1);
    expect(await demoStart(world({ user: "someone" }).deps, "x")).toBe(1);
  });

  it("fails cleanly when the variable can't be set (no commit)", async () => {
    const w = world({ ghFails: "variable" });
    expect(await demoStart(w.deps, "x")).toBe(1);
    expect(w.commits()).toBe(0);
    expect(w.said.join("\n")).toMatch(/HTTP 403/);
  });

  it("still starts but warns when a health URL isn't 200 or main's CI is running", async () => {
    const w = world({
      health: 503,
      ci: [
        { databaseId: 5, headSha: NEWER, status: "in_progress", conclusion: "" },
        { databaseId: 4, headSha: GREEN, status: "completed", conclusion: "success" },
      ],
    });
    expect(await demoStart(w.deps, "x")).toBe(0);
    const out = w.said.join("\n");
    expect(out).toMatch(/WARN.*health/);
    expect(out).toMatch(/CI 5 is running on main.*skipped/);
  });
});

describe("[PX-03] pnpm parallel demo end", () => {
  const demoOn = demoStagingValue({
    developer: "talha.syed",
    since: "2026-12-10 17:00",
    greenSha: GREEN,
    why: "client call",
  });

  it("clears the pause, opens staging, tells the other lane; no deploy when main didn't move", async () => {
    const w = world({ staging: demoOn });
    expect(await demoEnd(w.deps)).toBe(0);
    expect(w.varSets()).toEqual([`${DEMO_VAR} --body false`]);
    expect(parseParallel(w.files.parallel).staging).toBe("open");
    expect(w.files.signals).toMatch(/\| A \| B \| \*\*DEMO over\.\*\*/);
    expect(w.calls.some((c) => c[0] === "workflow")).toBe(false);
  });

  it("dispatches one staging deploy of the newest green main when main moved during the demo", async () => {
    const w = world({
      staging: demoOn,
      ci: [{ databaseId: 6, headSha: NEWER, status: "completed", conclusion: "success" }],
    });
    expect(await demoEnd(w.deps)).toBe(0);
    const dispatch = w.calls.filter((c) => c[0] === "workflow");
    expect(dispatch).toHaveLength(1);
    expect(dispatch[0]).toEqual(
      expect.arrayContaining(["deploy.yml", "environment=staging", `sha=${NEWER}`]),
    );
    // The pause is cleared before the dispatch, or the dispatched run would skip.
    const iVar = w.calls.findIndex((c) => c[0] === "variable");
    const iRun = w.calls.findIndex((c) => c[0] === "workflow");
    expect(iVar).toBeLessThan(iRun);
  });

  it("is a no-op (pause still cleared) when no demo is on, so both lanes may run it", async () => {
    const w = world({ staging: "open" });
    expect(await demoEnd(w.deps)).toBe(0);
    expect(w.varSets()).toEqual([`${DEMO_VAR} --body false`]);
    expect(w.commits()).toBe(0);
    expect(w.said.join("\n")).toMatch(/no demo on/);
  });

  it("leaves staging frozen when the pause can't be cleared (exit 1)", async () => {
    const w = world({ staging: demoOn, ghFails: "variable" });
    expect(await demoEnd(w.deps)).toBe(1);
    expect(w.commits()).toBe(0);
  });

  it("says so (exit 1) when the redeploy can't be dispatched, after opening staging", async () => {
    const w = world({
      staging: demoOn,
      ghFails: "workflow",
      ci: [{ databaseId: 6, headSha: NEWER, status: "completed", conclusion: "success" }],
    });
    expect(await demoEnd(w.deps)).toBe(1);
    expect(parseParallel(w.files.parallel).staging).toBe("open");
    expect(w.said.join("\n")).toMatch(/gh workflow run deploy\.yml/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// deploy.yml: the resolve job's `if:` evaluated as GitHub does (the subset the workflow uses: context paths,
// '…' literals, == / != (case-insensitive strings, missing → null), &&, ||, parentheses).

type Ctx = Record<string, unknown>;

function evalIf(expr: string, ctx: Ctx): boolean {
  const tokens = expr.match(/'[^']*'|==|!=|&&|\|\||[()]|[A-Za-z_][\w.-]*/g) ?? [];
  let i = 0;
  const peek = (): string | undefined => tokens[i];
  const lookup = (p: string): unknown =>
    p
      .split(".")
      .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Ctx)[k] : null), ctx) ?? null;
  const norm = (v: unknown): unknown => (typeof v === "string" ? v.toLowerCase() : v);
  const value = (): unknown => {
    const t = tokens[i++] ?? "";
    if (t === "(") {
      const v = or();
      i++; // ")"
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t === "true" || t === "false") return t === "true";
    return lookup(t);
  };
  const cmp = (): unknown => {
    const left = value();
    const op = peek();
    if (op !== "==" && op !== "!=") return left;
    i++;
    const same = norm(left) === norm(value());
    return op === "==" ? same : !same;
  };
  const and = (): unknown => {
    let v = cmp();
    while (peek() === "&&") {
      i++;
      const r = cmp();
      v = Boolean(v) && Boolean(r);
    }
    return v;
  };
  const or = (): unknown => {
    let v = and();
    while (peek() === "||") {
      i++;
      const r = and();
      v = Boolean(v) || Boolean(r);
    }
    return v;
  };
  const out = Boolean(or());
  expect(i, `unparsed tokens in: ${expr}`).toBe(tokens.length);
  return out;
}

describe("[PX-03] deploy.yml pauses staging deploys while STAGING_DEPLOY_PAUSED is true", () => {
  const workflow = parse(
    readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8"),
  ) as {
    jobs: Record<string, { if?: string; needs?: string | string[] }>;
  };
  const resolveIf = workflow.jobs.resolve?.if ?? "";
  const ciPush = {
    github: {
      event_name: "workflow_run",
      event: { workflow_run: { conclusion: "success", event: "push", head_branch: "main" } },
    },
  };
  const dispatch = (environment: string, action = "deploy") => ({
    github: { event_name: "workflow_dispatch", event: {} },
    inputs: { environment, action },
  });
  const paused = (c: object, v: string | undefined) => ({
    ...c,
    vars: v === undefined ? {} : { [DEMO_VAR]: v },
  });

  it("the gate is on the first job, which every other job needs", () => {
    expect(resolveIf).toContain(DEMO_VAR);
    for (const [name, job] of Object.entries(workflow.jobs))
      if (name !== "resolve") expect([job.needs].flat(), name).toContain("resolve");
  });

  it("not paused (unset or false): every trigger behaves as before", () => {
    for (const v of [undefined, "false", ""]) {
      expect(evalIf(resolveIf, paused(ciPush, v))).toBe(true);
      expect(evalIf(resolveIf, paused(dispatch("staging"), v))).toBe(true);
      expect(evalIf(resolveIf, paused(dispatch("production"), v))).toBe(true);
    }
    const failedCi = {
      github: {
        ...ciPush.github,
        event: { workflow_run: { ...ciPush.github.event.workflow_run, conclusion: "failure" } },
      },
    };
    expect(evalIf(resolveIf, paused(failedCi, undefined))).toBe(false);
  });

  it("paused: the automatic and the dispatched staging deploy skip; production and a staging rollback still run", () => {
    for (const v of ["true", "TRUE"]) {
      expect(evalIf(resolveIf, paused(ciPush, v))).toBe(false);
      expect(evalIf(resolveIf, paused(dispatch("staging"), v))).toBe(false);
      expect(evalIf(resolveIf, paused(dispatch("production"), v))).toBe(true);
      expect(evalIf(resolveIf, paused(dispatch("staging", "rollback"), v))).toBe(true);
    }
  });
});

describe("[PX-03] the rest of the tooling respects a demo", () => {
  const demoOn = demoStagingValue({
    developer: "talha.syed",
    since: "2026-12-10 17:00",
    greenSha: GREEN,
    why: "client call",
  });

  it("status: a demo blocks landing for both lanes, the demo-giver's included", () => {
    const state = parseParallel(parallelMd(demoOn));
    for (const lane of state.lanes) {
      const facts: StewardFacts = {
        me: lane,
        state,
        myBranch: "wip/x",
        myFiles: [],
        behindMain: 0,
        conflictsWithMain: [],
        others: [],
        mainMigrations: [],
        newIds: [],
        mainCi: "green",
        landing: true,
      };
      const demo = stewardFindings(facts).filter((f) => /DEMO/.test(f.what));
      expect(demo, lane.id).toHaveLength(1);
      expect(demo[0]?.level).toBe("block");
      expect(demo[0]?.action).toMatch(/push nothing to main/);
      expect(
        stewardFindings({ ...facts, landing: false }).find((f) => /DEMO/.test(f.what))?.level,
      ).toBe("warn");
    }
  });

  it("gate-staging: staging steps never run inside a demo, even the demo-giver's own", () => {
    expect(freezeCheck(parallelMd(demoOn), "talha.syed")).toMatch(/demo is on/);
    expect(freezeCheck(parallelMd(demoOn), "Syedbadeshah76")).toMatch(/demo is on/);
  });
});
