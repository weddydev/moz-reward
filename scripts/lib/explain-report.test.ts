import { describe, expect, it } from "vitest";
import {
  bigSeqScans,
  buildReport,
  explainPostgresArgs,
  explainRefusal,
  parseJsonLog,
  parseRelSizes,
  parseStatements,
  parseTableStats,
  percentile,
  renderPlanTree,
  scanKinds,
  summaryMarkdown,
  type PlanNode,
} from "./explain-report";

// A query id above 2^53: JSON.parse would round it, so the parser must keep it as the log's own digits.
const BIG_ID = "-7334872094561538215";
const OTHER_ID = "4211";

function logLine(opts: {
  queryId: string;
  ms: number;
  plan: PlanNode;
  user?: string;
  db?: string;
  text?: string;
}): string {
  const body = JSON.stringify({ "Query Text": opts.text ?? "select 1", Plan: opts.plan }, null, 2);
  const head = JSON.stringify({
    timestamp: "2026-12-16 05:00:00.000 UTC",
    user: opts.user ?? "moz_app",
    dbname: opts.db ?? "moz",
    pid: 77,
    error_severity: "LOG",
    message: `duration: ${String(opts.ms)} ms  plan:\n${body}`,
  });
  // jsonlog writes query_id as a bare 64-bit integer.
  return `${head.slice(0, -1)},"query_id":${opts.queryId},"backend_type":"client backend"}`;
}

const indexPlan: PlanNode = {
  "Node Type": "Index Scan",
  "Relation Name": "memberships",
  "Index Name": "memberships_user_idx",
  "Actual Rows": 1,
  "Actual Loops": 1,
  "Actual Total Time": 0.02,
};
const seqPlan: PlanNode = {
  "Node Type": "Nested Loop",
  "Actual Rows": 3,
  "Actual Loops": 1,
  Plans: [
    { "Node Type": "Seq Scan", "Relation Name": "ledger_entries", "Actual Rows": 3 },
    { "Node Type": "Seq Scan", "Relation Name": "plans", "Actual Rows": 4 },
  ],
};

describe("[P5-08] explain report: parsing", () => {
  it("[P5-08] reads auto_explain lines from jsonlog, keeping a 64-bit query id exact and skipping other lines", () => {
    const text = [
      logLine({ queryId: BIG_ID, ms: 1.5, plan: indexPlan, text: "select * from memberships" }),
      JSON.stringify({ message: "checkpoint starting: time", query_id: 0 }),
      "not json at all",
      logLine({ queryId: OTHER_ID, ms: 0.25, plan: seqPlan }),
      "",
    ].join("\n");
    const entries = parseJsonLog(text);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      queryId: BIG_ID,
      idFromPlan: false,
      durationMs: 1.5,
      user: "moz_app",
      db: "moz",
      queryText: "select * from memberships",
    });
    expect(entries[0]?.plan["Node Type"]).toBe("Index Scan");
    expect(entries[1]?.queryId).toBe(OTHER_ID);
  });

  it("[P5-08] takes the query id from the plan's own Query Identifier, not the log line's (the next statement's under unnamed portals)", () => {
    // postgres.js runs every statement in the unnamed portal: a statement's executor ends (and auto_explain logs it)
    // only when the next Bind replaces the portal, after that next statement's id was reported. First real run: a
    // `count(*) from rewards` row showed the plan of the shop-closures read that followed it.
    const plan = { ...indexPlan };
    const body = JSON.stringify({
      "Query Text": "select 1",
      "Query Identifier": 0,
      Plan: plan,
    }).replace('"Query Identifier":0', `"Query Identifier":${BIG_ID}`);
    const line = `${JSON.stringify({ user: "moz_app", dbname: "moz", message: `duration: 0.5 ms  plan:\n${body}` }).slice(0, -1)},"query_id":${OTHER_ID}}`;
    expect(parseJsonLog(line)[0]).toMatchObject({ queryId: BIG_ID, idFromPlan: true });
  });

  it("[P5-08] reads pg_stat_statements, relation sizes and table scan counts from psql's tab-separated output", () => {
    const stmts = parseStatements(
      `${BIG_ID}\tmoz_app\t120\t0.5\t60\t120\tselect * from memberships where user_id = $1\n${OTHER_ID}\tmoz_auth\t7\t2\t14\t7\tselect 1\n`,
    );
    expect(stmts).toEqual([
      {
        queryId: BIG_ID,
        role: "moz_app",
        calls: 120,
        meanMs: 0.5,
        totalMs: 60,
        rows: 120,
        query: "select * from memberships where user_id = $1",
      },
      {
        queryId: OTHER_ID,
        role: "moz_auth",
        calls: 7,
        meanMs: 2,
        totalMs: 14,
        rows: 7,
        query: "select 1",
      },
    ]);
    expect(parseRelSizes("ledger_entries\t52000\nplans\t4\n")).toEqual(
      new Map([
        ["ledger_entries", 52_000],
        ["plans", 4],
      ]),
    );
    expect(parseTableStats("ledger_entries\t3\t156000\t52000\n")).toEqual([
      { table: "ledger_entries", seqScans: 3, seqRowsRead: 156_000, liveRows: 52_000 },
    ]);
  });

  it("[P5-08] refuses a malformed row instead of guessing", () => {
    expect(() => parseStatements("12\tmoz_app\tmany\t1\t1\t1\tselect 1\n")).toThrow(/row 1/);
  });
});

describe("[P5-08] explain report: plans", () => {
  it("[P5-08] names every scan node and flags only seq scans on tables over 10,000 rows", () => {
    expect(scanKinds(indexPlan)).toEqual(["Index Scan using memberships_user_idx on memberships"]);
    expect(scanKinds(seqPlan)).toEqual(["Seq Scan on ledger_entries", "Seq Scan on plans"]);
    const sizes = new Map([
      ["ledger_entries", 52_000],
      ["plans", 4],
    ]);
    expect(bigSeqScans(seqPlan, sizes)).toEqual(["ledger_entries"]);
    // Exactly 10,000 rows is not "over" 10,000; an unknown relation (a CTE, a function scan) is not flagged.
    expect(bigSeqScans(seqPlan, new Map([["ledger_entries", 10_000]]))).toEqual([]);
    expect(bigSeqScans(indexPlan, sizes)).toEqual([]);
  });

  it("[P5-08] p95 is the nearest rank; an empty list has none", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(
      percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 95),
    ).toBe(19);
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });

  it("[P5-08] renders a plan as an indented tree with rows and time", () => {
    const tree = renderPlanTree(seqPlan);
    expect(tree.split("\n")).toEqual([
      "Nested Loop (rows=3 loops=1)",
      "  -> Seq Scan on ledger_entries (rows=3)",
      "  -> Seq Scan on plans (rows=4)",
    ]);
    expect(renderPlanTree(indexPlan)).toBe(
      "Index Scan using memberships_user_idx on memberships (rows=1 loops=1 time=0.020 ms)",
    );
  });
});

describe("[P5-08] explain report: the top 20", () => {
  const sizes = new Map([
    ["memberships", 50_000],
    ["ledger_entries", 52_000],
    ["plans", 4],
  ]);

  it("[P5-08] ranks app statements by calls, skips ones that read no table, and fails on a big seq scan", () => {
    const statements = [
      {
        queryId: "1",
        role: "moz_app",
        calls: 500,
        meanMs: 0.01,
        totalMs: 5,
        rows: 500,
        query: "select set_config($1, $2, true)",
      },
      {
        queryId: "2",
        role: "moz_app",
        calls: 300,
        meanMs: 0.4,
        totalMs: 120,
        rows: 300,
        query: "select * from memberships where user_id = $1",
      },
      {
        queryId: "3",
        role: "moz_worker",
        calls: 40,
        meanMs: 9,
        totalMs: 360,
        rows: 40,
        query: "select * from ledger_entries join plans on true",
      },
      {
        queryId: "4",
        role: "postgres",
        calls: 900,
        meanMs: 1,
        totalMs: 900,
        rows: 1,
        query: "select * from pg_stat_statements",
      },
    ];
    const entries = [
      ...[0.3, 0.5, 0.4, 2.0].map((ms) => ({
        queryId: "2",
        durationMs: ms,
        user: "moz_app",
        db: "moz",
        queryText: statements[1]?.query ?? "",
        plan: indexPlan,
      })),
      { queryId: "3", durationMs: 9, user: "moz_worker", db: "moz", queryText: "x", plan: seqPlan },
      {
        queryId: "1",
        durationMs: 0.01,
        user: "moz_app",
        db: "moz",
        queryText: "x",
        plan: { "Node Type": "Result" },
      },
    ];
    const report = buildReport({
      statements,
      entries,
      sizes,
      tableStats: [{ table: "ledger_entries", seqScans: 1, seqRowsRead: 52_000, liveRows: 52_000 }],
      roles: ["moz_app", "moz_auth", "moz_worker"],
    });
    expect(report.top.map((q) => q.queryId)).toEqual(["2", "3"]);
    expect(report.skippedNoTable).toBe(1);
    expect(report.top[0]).toMatchObject({
      rank: 1,
      calls: 300,
      p95Ms: 2.0,
      maxMs: 2.0,
      plans: 4,
      bigSeqScans: [],
    });
    expect(report.top[1]).toMatchObject({ rank: 2, bigSeqScans: ["ledger_entries"] });
    expect(report.verdict.ok).toBe(false);
    expect(report.verdict.problems).toEqual([
      "#2 (moz_worker, 40 calls) seq scan on ledger_entries (52,000 rows)",
    ]);
    // A table read by seq scan during the run but in no logged plan (a function or trigger body) is named too.
    expect(report.unattributed).toEqual([]);
  });

  it("[P5-08] names a big table seq-scanned only inside a nested statement, and passes when every read is keyed", () => {
    const report = buildReport({
      statements: [
        {
          queryId: "2",
          role: "moz_app",
          calls: 3,
          meanMs: 0.4,
          totalMs: 1.2,
          rows: 3,
          query: "select * from memberships",
        },
      ],
      entries: [
        {
          queryId: "2",
          durationMs: 0.4,
          user: "moz_app",
          db: "moz",
          queryText: "x",
          plan: indexPlan,
        },
      ],
      sizes,
      tableStats: [
        { table: "memberships", seqScans: 2, seqRowsRead: 100_000, liveRows: 50_000 },
        { table: "plans", seqScans: 40, seqRowsRead: 160, liveRows: 4 },
      ],
      roles: ["moz_app"],
    });
    expect(report.verdict.ok).toBe(true);
    expect(report.unattributed).toEqual([
      { table: "memberships", seqScans: 2, seqRowsRead: 100_000, liveRows: 50_000 },
    ]);
    const md = summaryMarkdown(report);
    expect(md).toContain(
      "| 1 | moz_app | 3 | 0.40 | 0.40 | Index Scan using memberships_user_idx on memberships | — |",
    );
    expect(md).toContain("memberships: 2 seq scans outside the logged top-level plans");
  });

  it("[P5-08] a statement with no logged plan keeps its row, p95 unknown, judged by its text", () => {
    const report = buildReport({
      statements: [
        {
          queryId: "9",
          role: "moz_auth",
          calls: 12,
          meanMs: 0.2,
          totalMs: 2.4,
          rows: 12,
          query: "select * from sessions where token = $1",
        },
      ],
      entries: [],
      sizes,
      tableStats: [],
      roles: ["moz_auth"],
    });
    expect(report.top).toHaveLength(1);
    expect(report.top[0]).toMatchObject({ p95Ms: null, plans: 0, scans: [] });
    // No plan = no evidence for that statement: the run fails rather than passing on nothing.
    expect(report.verdict.ok).toBe(false);
    expect(report.verdict.problems).toEqual(["#1 (moz_auth, 12 calls) no plan logged"]);
    expect(summaryMarkdown(report)).toContain(
      "| 1 | moz_auth | 12 | 0.20 | n/a | (no plan logged) | — |",
    );
  });
});

describe("[P5-08] db:explain: where it may run and how its Postgres is set up", () => {
  it("[P5-08] runs on a laptop only (local or test), never with a staging or production env or on CI", () => {
    expect(explainRefusal({})).toBeNull();
    expect(explainRefusal({ APP_ENV: "local" })).toBeNull();
    expect(explainRefusal({ APP_ENV: "test" })).toBeNull();
    expect(explainRefusal({ APP_ENV: "staging" })).toMatch(/laptop only/);
    expect(explainRefusal({ APP_ENV: "production" })).toMatch(/laptop only/);
    expect(explainRefusal({ APP_ENV: "test", CI: "true" })).toMatch(/not on CI/);
  });

  it("[P5-08] loads pg_stat_statements and auto_explain (off until the k6 window) only in the throwaway container", () => {
    const args = explainPostgresArgs();
    const settings = new Map(
      args.filter((_, i) => args[i - 1] === "-c").map((kv) => kv.split("=") as [string, string]),
    );
    expect(settings.get("shared_preload_libraries")).toBe("pg_stat_statements,auto_explain");
    expect(settings.get("compute_query_id")).toBe("on");
    expect(settings.get("pg_stat_statements.track")).toBe("top");
    expect(settings.get("pg_stat_statements.track_utility")).toBe("off");
    // Plans are logged only once db:explain turns this on for the k6 window (ALTER SYSTEM + reload), so it must not be
    // on the command line: a `-c` setting outranks postgresql.auto.conf and the switch would do nothing (first run
    // logged 0 plans). Its default is -1 (off), so migrations and the seed stay fast.
    expect(settings.has("auto_explain.log_min_duration")).toBe(false);
    expect(settings.get("auto_explain.log_analyze")).toBe("on");
    expect(settings.get("auto_explain.log_format")).toBe("json");
    // Verbose plans carry "Query Identifier", the only reliable link from a plan to its pg_stat_statements row.
    expect(settings.get("auto_explain.log_verbose")).toBe("on");
    expect(settings.get("log_destination")).toBe("jsonlog");
    expect(settings.get("logging_collector")).toBe("on");
    expect(args.filter((a) => a === "-c")).toHaveLength(settings.size);
  });
});
