/**
 * P5-08 step G (`pnpm db:explain`, scripts/db-explain.ts): the pure half of the DB query review. Reads what the
 * throwaway Postgres recorded under the launch k6 mix (pg_stat_statements rows, auto_explain plans from the jsonlog,
 * relation sizes, per-table scan counts) and builds the report: the top 20 statements by calls, each with its mean
 * (pg_stat_statements) and p95 (auto_explain durations), its scan kinds, and any sequential scan on a table over
 * 10,000 rows (the brief's criterion). No database here; unit-tested in explain-report.test.ts.
 */

export const SEQ_SCAN_MIN_ROWS = 10_000;
export const TOP_N = 20;

export type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Actual Total Time"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
};

export type PlanEntry = {
  /** pg's 64-bit query id as the log's own digits (above 2^53 a JS number would round it). */
  queryId: string;
  /** True when the id came from the plan's own "Query Identifier" (log_verbose), not the log line. */
  idFromPlan?: boolean;
  durationMs: number;
  user: string;
  db: string;
  queryText: string;
  plan: PlanNode;
};

export type Statement = {
  queryId: string;
  role: string;
  calls: number;
  meanMs: number;
  totalMs: number;
  rows: number;
  query: string;
};

export type TableScanStat = {
  table: string;
  seqScans: number;
  seqRowsRead: number;
  liveRows: number;
};

export type QueryReport = {
  rank: number;
  queryId: string;
  role: string;
  query: string;
  calls: number;
  meanMs: number;
  p95Ms: number | null;
  maxMs: number | null;
  plans: number;
  scans: string[];
  bigSeqScans: string[];
  /** The slowest logged plan (EXPLAIN ANALYZE as auto_explain recorded it). */
  slowest: PlanNode | null;
};

export type ExplainReport = {
  top: QueryReport[];
  /** Statements left out of the ranking because they read no table (`select set_config(…)` and the like). */
  skippedNoTable: number;
  /** Tables over the size limit that were seq-scanned during the run but in no logged top-level plan. */
  unattributed: TableScanStat[];
  /** Big seq scans in logged plans of statements outside the top 20 (reported, not the criterion). */
  otherBigSeqScans: string[];
  verdict: { ok: boolean; problems: string[] };
};

const DURATION = /^duration: ([\d.]+) ms {2}plan:\n([\s\S]*)$/;
const QUERY_ID = /"query_id":(-?\d+)/;
const PLAN_QUERY_ID = /"Query Identifier": ?(-?\d+)/;

/** The auto_explain entries of a Postgres jsonlog (one JSON object a line); every other line is skipped. */
export function parseJsonLog(text: string): PlanEntry[] {
  const out: PlanEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let row: { message?: unknown; user?: unknown; dbname?: unknown };
    try {
      row = JSON.parse(line) as typeof row;
    } catch {
      continue;
    }
    const m = typeof row.message === "string" ? DURATION.exec(row.message) : null;
    const id = QUERY_ID.exec(line)?.[1];
    if (!m || !id) continue;
    let body: { "Query Text"?: unknown; Plan?: unknown };
    try {
      body = JSON.parse(m[2] ?? "") as typeof body;
    } catch {
      continue;
    }
    if (!body.Plan || typeof body.Plan !== "object") continue;
    out.push({
      // The plan's own id first (auto_explain.log_verbose): the log line's query_id is whatever statement was
      // current when the plan was logged, which under unnamed portals is the next one (the portal ends at its Bind).
      queryId: PLAN_QUERY_ID.exec(m[2] ?? "")?.[1] ?? id,
      idFromPlan: PLAN_QUERY_ID.test(m[2] ?? ""),
      durationMs: Number(m[1]),
      user: typeof row.user === "string" ? row.user : "",
      db: typeof row.dbname === "string" ? row.dbname : "",
      queryText: typeof body["Query Text"] === "string" ? body["Query Text"] : "",
      plan: body.Plan as PlanNode,
    });
  }
  return out;
}

function rows(tsv: string, width: number): string[][] {
  return tsv
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l, i) => {
      const cells = l.split("\t");
      if (cells.length < width)
        throw new Error(`explain report: row ${String(i + 1)} has ${String(cells.length)} cells`);
      // The last column may itself hold tabs (query text): join the rest back.
      return [...cells.slice(0, width - 1), cells.slice(width - 1).join("\t")];
    });
}

function num(cell: string | undefined, row: number): number {
  const n = Number(cell);
  if (cell === undefined || cell.trim() === "" || !Number.isFinite(n))
    throw new Error(`explain report: row ${String(row)} has a non-number "${String(cell)}"`);
  return n;
}

/** `queryid, role, calls, mean_exec_time, total_exec_time, rows, query` (psql -At -F'\t'). */
export function parseStatements(tsv: string): Statement[] {
  return rows(tsv, 7).map((c, i) => ({
    queryId: c[0] ?? "",
    role: c[1] ?? "",
    calls: num(c[2], i + 1),
    meanMs: num(c[3], i + 1),
    totalMs: num(c[4], i + 1),
    rows: num(c[5], i + 1),
    query: c[6] ?? "",
  }));
}

/** `relname, reltuples` (after ANALYZE). */
export function parseRelSizes(tsv: string): Map<string, number> {
  return new Map(rows(tsv, 2).map((c, i) => [c[0] ?? "", num(c[1], i + 1)]));
}

/** `relname, seq_scan, seq_tup_read, n_live_tup` from pg_stat_user_tables. */
export function parseTableStats(tsv: string): TableScanStat[] {
  return rows(tsv, 4).map((c, i) => ({
    table: c[0] ?? "",
    seqScans: num(c[1], i + 1),
    seqRowsRead: num(c[2], i + 1),
    liveRows: num(c[3], i + 1),
  }));
}

function walk(node: PlanNode, fn: (n: PlanNode) => void): void {
  fn(node);
  for (const child of node.Plans ?? []) walk(child, fn);
}

function label(n: PlanNode): string {
  const idx = n["Index Name"] ? ` using ${n["Index Name"]}` : "";
  const rel = n["Relation Name"] ? ` on ${n["Relation Name"]}` : "";
  return `${n["Node Type"]}${idx}${rel}`;
}

/** Every scan node that reads a relation, as "<kind>[ using <index>] on <table>", in plan order. */
export function scanKinds(plan: PlanNode): string[] {
  const out: string[] = [];
  walk(plan, (n) => {
    if (n["Relation Name"] && /Scan/.test(n["Node Type"])) out.push(label(n));
  });
  return out;
}

/** The tables of `plan` read by a Seq Scan whose size is over `min` rows (unknown relations are not flagged). */
export function bigSeqScans(
  plan: PlanNode,
  sizes: ReadonlyMap<string, number>,
  min = SEQ_SCAN_MIN_ROWS,
): string[] {
  const out: string[] = [];
  walk(plan, (n) => {
    const rel = n["Relation Name"];
    if (n["Node Type"] === "Seq Scan" && rel && (sizes.get(rel) ?? 0) > min && !out.includes(rel))
      out.push(rel);
  });
  return out;
}

/** Nearest-rank percentile; null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[i] ?? null;
}

/** A plan as an indented tree, one node a line, with actual rows, loops and time where recorded. */
export function renderPlanTree(plan: PlanNode, depth = 0): string {
  const facts = [
    plan["Actual Rows"] !== undefined ? `rows=${String(plan["Actual Rows"])}` : null,
    plan["Actual Loops"] !== undefined ? `loops=${String(plan["Actual Loops"])}` : null,
    plan["Actual Total Time"] !== undefined
      ? `time=${plan["Actual Total Time"].toFixed(3)} ms`
      : null,
  ].filter((f): f is string => f !== null);
  const head = `${depth === 0 ? "" : `${"  ".repeat(depth)}-> `}${label(plan)}${facts.length ? ` (${facts.join(" ")})` : ""}`;
  return [head, ...(plan.Plans ?? []).map((c) => renderPlanTree(c, depth + 1))].join("\n");
}

const READS_TABLE = /\b(from|into|update|join)\s+(?!\(|unnest\b|generate_series\b)[a-z_"]/i;

/**
 * The report. Ranking: statements of the app's roles by calls, leaving out those that read no table (judged by
 * their logged plans, or by their text when none was logged). Verdict: no seq scan on a table over the limit in a
 * top-20 plan.
 */
export function buildReport(input: {
  statements: readonly Statement[];
  entries: readonly PlanEntry[];
  sizes: ReadonlyMap<string, number>;
  tableStats: readonly TableScanStat[];
  roles: readonly string[];
  top?: number;
  min?: number;
}): ExplainReport {
  const min = input.min ?? SEQ_SCAN_MIN_ROWS;
  const byId = new Map<string, PlanEntry[]>();
  for (const e of input.entries) {
    const list = byId.get(e.queryId) ?? [];
    list.push(e);
    byId.set(e.queryId, list);
  }
  const readsTable = (s: Statement): boolean => {
    const plans = byId.get(s.queryId);
    if (plans?.length) return plans.some((p) => scanKinds(p.plan).length > 0);
    return READS_TABLE.test(s.query);
  };
  const candidates = input.statements
    .filter((s) => input.roles.includes(s.role))
    .sort((a, b) => b.calls - a.calls || b.totalMs - a.totalMs);
  const ranked = candidates.filter(readsTable);
  const skippedNoTable = candidates.length - ranked.length;

  const top: QueryReport[] = ranked.slice(0, input.top ?? TOP_N).map((s, i) => {
    const plans = byId.get(s.queryId) ?? [];
    const durations = plans.map((p) => p.durationMs);
    const scans = [...new Set(plans.flatMap((p) => scanKinds(p.plan)))];
    const big = [...new Set(plans.flatMap((p) => bigSeqScans(p.plan, input.sizes, min)))];
    const slowest = plans.reduce<PlanEntry | null>(
      (a, b) => (a && a.durationMs >= b.durationMs ? a : b),
      null,
    );
    return {
      rank: i + 1,
      queryId: s.queryId,
      role: s.role,
      query: s.query,
      calls: s.calls,
      meanMs: s.meanMs,
      p95Ms: percentile(durations, 95),
      maxMs: durations.length ? Math.max(...durations) : null,
      plans: plans.length,
      scans,
      bigSeqScans: big,
      slowest: slowest?.plan ?? null,
    };
  });

  const topIds = new Set(top.map((q) => q.queryId));
  const seenSeq = new Set<string>();
  const otherBigSeqScans: string[] = [];
  for (const e of input.entries) {
    for (const rel of bigSeqScans(e.plan, input.sizes, min)) {
      seenSeq.add(rel);
      const line = `${rel} (query ${e.queryId}, ${e.user})`;
      if (!topIds.has(e.queryId) && !otherBigSeqScans.includes(line)) otherBigSeqScans.push(line);
    }
  }
  const unattributed = input.tableStats.filter(
    (t) => t.seqScans > 0 && t.liveRows > min && !seenSeq.has(t.table),
  );

  const problems = top.flatMap((q) => [
    ...(q.plans === 0
      ? [`#${String(q.rank)} (${q.role}, ${q.calls.toLocaleString("en-GB")} calls) no plan logged`]
      : []),
    ...q.bigSeqScans.map(
      (rel) =>
        `#${String(q.rank)} (${q.role}, ${q.calls.toLocaleString("en-GB")} calls) seq scan on ${rel} (${(input.sizes.get(rel) ?? 0).toLocaleString("en-GB")} rows)`,
    ),
  ]);
  return {
    top,
    skippedNoTable,
    unattributed,
    otherBigSeqScans,
    verdict: { ok: problems.length === 0, problems },
  };
}

const ms = (n: number | null): string => (n === null ? "n/a" : n.toFixed(2));
const oneLine = (q: string, max: number): string => {
  const flat = q.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The short table (20 lines) for the plan/evidence file. */
export function summaryMarkdown(report: ExplainReport): string {
  const lines = [
    "| # | role | calls | mean ms | p95 ms | scans | seq > 10k | query |",
    "|---|---|---|---|---|---|---|---|",
    ...report.top.map(
      (q) =>
        `| ${String(q.rank)} | ${q.role} | ${String(q.calls)} | ${ms(q.meanMs)} | ${ms(q.p95Ms)} | ${q.scans.length ? q.scans.join("; ") : "(no plan logged)"} | ${q.bigSeqScans.length ? q.bigSeqScans.join(", ") : "—"} | \`${oneLine(q.query, 90)}\` |`,
    ),
    "",
    `Verdict: ${report.verdict.ok ? "every top-20 statement has logged plans and none seq-scans a table over 10,000 rows" : `FAIL: ${report.verdict.problems.join("; ")}`}. Statements reading no table left out of the ranking: ${String(report.skippedNoTable)}.`,
  ];
  for (const t of report.unattributed)
    lines.push(
      `- ${t.table}: ${String(t.seqScans)} seq scans outside the logged top-level plans (${t.seqRowsRead.toLocaleString("en-GB")} rows read; ${t.liveRows.toLocaleString("en-GB")} live)`,
    );
  for (const o of report.otherBigSeqScans) lines.push(`- outside the top 20: seq scan on ${o}`);
  return lines.join("\n");
}

/** The full report: the summary, then each top-20 statement's text and slowest plan. */
export function fullMarkdown(report: ExplainReport, meta: readonly string[]): string {
  const parts = [
    "# P5-08 step G: DB query review (EXPLAIN ANALYZE, launch-tier seed)",
    "",
    ...meta,
    "",
  ];
  parts.push(summaryMarkdown(report), "");
  for (const q of report.top) {
    parts.push(
      `## #${String(q.rank)} · ${q.role} · ${String(q.calls)} calls · mean ${ms(q.meanMs)} ms · p95 ${ms(q.p95Ms)} ms · max ${ms(q.maxMs)} ms · ${String(q.plans)} plans`,
      "",
      "```sql",
      q.query.trim(),
      "```",
      "",
      "Slowest logged plan:",
      "",
      "```",
      q.slowest ? renderPlanTree(q.slowest) : "(no plan logged)",
      "```",
      "",
    );
  }
  return parts.join("\n");
}

/** db:explain runs on a laptop only: its own throwaway Postgres, never a staging or production env, never CI. */
export function explainRefusal(env: Readonly<Record<string, string | undefined>>): string | null {
  const appEnv = env.APP_ENV ?? "local";
  if (appEnv !== "local" && appEnv !== "test")
    return `db:explain is laptop only (APP_ENV=${appEnv}); it starts its own throwaway Postgres`;
  if (env.CI)
    return "db:explain is not on CI: it needs the laptop's Docker, a production build and k6";
  return null;
}

/**
 * The throwaway Postgres's settings (plan decision 5): pg_stat_statements and auto_explain live only here, never in
 * the dev compose, staging or production. auto_explain stays off (its default, -1) until db:explain turns it on for the
 * k6 window with ALTER SYSTEM; never set it here, as a `-c` setting outranks postgresql.auto.conf;
 * its plans go to a jsonlog file, one JSON object a line, with the statement's query id.
 */
export function explainPostgresArgs(): string[] {
  const settings: Record<string, string> = {
    shared_preload_libraries: "pg_stat_statements,auto_explain",
    compute_query_id: "on",
    "pg_stat_statements.track": "top",
    "pg_stat_statements.track_utility": "off",
    "pg_stat_statements.max": "10000",
    "auto_explain.log_analyze": "on",
    "auto_explain.log_buffers": "on",
    "auto_explain.log_timing": "on",
    "auto_explain.log_format": "json",
    // Verbose plans carry "Query Identifier": the link from a plan to its pg_stat_statements row.
    "auto_explain.log_verbose": "on",
    "auto_explain.log_nested_statements": "off",
    logging_collector: "on",
    log_destination: "jsonlog",
    log_rotation_size: "0",
    log_rotation_age: "0",
  };
  return Object.entries(settings).flatMap(([k, v]) => ["-c", `${k}=${v}`]);
}
