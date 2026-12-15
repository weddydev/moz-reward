/**
 * `pnpm db:explain` (P5-08 step G; plan docs/plans/p5-08.md §2 row 6, decisions 5–6): the DB query review on the
 * launch-tier seed, laptop only. Steps:
 *   1. the E2E production build (`.next-e2e`, APP_ENV=test; reused when the sources are unchanged);
 *   2. a throwaway Postgres (the dev image) with pg_stat_statements and auto_explain (scripts/lib/explain-report.ts
 *      `explainPostgresArgs`), set up as a release does (bootstrap, migrations as moz_owner, demo seed as moz_worker);
 *   3. the launch-tier load seed and 1,000 customer sessions (scripts/db-explain-seed.ts), then ANALYZE;
 *   4. `next start` on :3200 against it (TRUSTED_PROXY=none: one laptop IP, per-IP limits skipped as locally);
 *   5. counters reset, auto_explain on (every statement, EXPLAIN ANALYZE), k6 `tests/load/launch.js` at a modest
 *      rate (EXPLAIN_RATE req/s, default 5, for EXPLAIN_DURATION, default 3m; scans at 2/s): indicative (CLAUDE.md §3);
 *   6. the report: top 20 statements by calls, mean and p95, scan kinds, seq scans on tables over 10,000 rows.
 * Writes `.artifacts/perf/explain-<stamp>.md` (full: each statement's slowest plan) and `…-summary.md`. Exit 0 = no
 * seq scan on a table over 10,000 rows in the top 20. The container, the server and the token file are removed
 * whatever happens. EXPLAIN_MEMBERS scales the seed down if the Docker VM is short of memory (say so in the evidence).
 */
import "./load-env";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureProductionBuild, NEXT_CLI } from "./e2e";
import { e2eVapid } from "./lib/e2e-vapid";
import {
  buildReport,
  explainPostgresArgs,
  explainRefusal,
  fullMarkdown,
  parseJsonLog,
  parseRelSizes,
  parseStatements,
  parseTableStats,
  summaryMarkdown,
} from "./lib/explain-report";
import { bootstrapHeader, devPostgresImage, ownerUrl, run, waitReady } from "./release-db-check";
import { isDirectRun } from "../src/lib/is-direct-run";
import { e2eServerEnv } from "../tests/e2e/support/server-env";

const PORT = 3200;
const OUT_DIR = path.join(".artifacts", "perf");
const APP_ROLES = ["moz_app", "moz_auth", "moz_worker"] as const;

const log = (line: string): void => {
  console.warn(`[db-explain] ${line}`);
};

async function waitForServer(url: string, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next start exited (${String(server.exitCode)})`);
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error("next start not ready within 120 s");
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

async function main(): Promise<number> {
  const refusal = explainRefusal(process.env);
  if (refusal) {
    console.error(`[db-explain] refused: ${refusal}`);
    return 2;
  }
  const rate = Number(process.env.EXPLAIN_RATE ?? 5);
  const duration = process.env.EXPLAIN_DURATION ?? "3m";
  const members = Number(process.env.EXPLAIN_MEMBERS ?? 50_000);

  log("1/6 production build (.next-e2e)");
  if (!ensureProductionBuild().ok) return 1;

  const image = devPostgresImage(readFileSync("infra/docker-compose.dev.yml", "utf8"));
  const bootstrap = readFileSync("infra/postgres/bootstrap.sql", "utf8");
  const pw = {
    super: randomBytes(18).toString("hex"),
    owner: randomBytes(18).toString("hex"),
    app: randomBytes(18).toString("hex"),
    auth: randomBytes(18).toString("hex"),
    worker: randomBytes(18).toString("hex"),
  };
  const name = `moz-explain-db-${randomBytes(4).toString("hex")}`;
  const secretDir = mkdtempSync(path.join(tmpdir(), "moz-explain-"));
  const tokens = path.join(secretDir, "load-tokens.json");
  let server: ChildProcess | null = null;
  const psql = (input: string, db = "moz", extra: string[] = []): string =>
    run(
      "docker",
      [
        "exec",
        "-i",
        "-u",
        "postgres",
        name,
        "psql",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        ...extra,
        "-d",
        db,
      ],
      { input, maxBuffer: 64 * 1024 * 1024 },
    );
  const query = (sql: string): string => psql(sql, "moz", ["-At", "-F", "\t"]);

  const cleanup = (): void => {
    if (server && server.exitCode === null) server.kill("SIGTERM");
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    rmSync(secretDir, { recursive: true, force: true });
  };
  process.once("SIGINT", () => {
    cleanup();
    process.exit(130);
  });

  try {
    log(`2/6 throwaway Postgres ${name} (${image}, 1 GB) + release setup`);
    run(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "--memory",
        "1g",
        "-e",
        "POSTGRES_PASSWORD",
        "-p",
        "127.0.0.1::5432",
        image,
        "postgres",
        ...explainPostgresArgs(),
      ],
      { env: { ...process.env, POSTGRES_PASSWORD: pw.super } },
    );
    waitReady(name);
    const port = Number(
      run("docker", ["port", name, "5432/tcp"]).trim().split("\n")[0]?.split(":").pop(),
    );
    if (!Number.isInteger(port) || port <= 0) throw new Error("could not read the Postgres port");
    psql(bootstrapHeader(pw) + bootstrap, "postgres");
    psql(
      `SET log_statement = 'none';\n\\set owner_password '${pw.owner}'\nALTER ROLE moz_owner PASSWORD :'owner_password';\n`,
      "postgres",
    );
    run("pnpm", ["-s", "exec", "tsx", "src/server/db/migrate.ts", "--url-stdin"], {
      input: `${ownerUrl(pw.owner, port)}\n`,
      stdio: ["pipe", "ignore", "pipe"],
    });
    psql(bootstrapHeader(pw) + bootstrap, "postgres");
    psql("CREATE EXTENSION IF NOT EXISTS pg_stat_statements;");
    const dbEnv = {
      DATABASE_URL: ownerUrl(pw.app, port, "moz_app"),
      DATABASE_URL_AUTH: ownerUrl(pw.auth, port, "moz_auth"),
      DATABASE_URL_WORKER: ownerUrl(pw.worker, port, "moz_worker"),
      DATABASE_URL_MIGRATIONS: ownerUrl(pw.owner, port),
    };
    run("pnpm", ["-s", "db:seed"], {
      env: { ...process.env, ...dbEnv },
      stdio: ["ignore", "ignore", "pipe"],
    });

    log(
      `3/6 launch-tier load seed (${members.toLocaleString("en-GB")} members) + sessions, ANALYZE`,
    );
    const appEnv = {
      ...e2eServerEnv(),
      ...dbEnv,
      APP_URL: `http://localhost:${String(PORT)}`,
      REDIS_KEY_PREFIX: "explain:",
      TRUSTED_PROXY: "none",
    };
    run(
      "pnpm",
      [
        "-s",
        "exec",
        "tsx",
        "--import",
        "./scripts/server-only-hook.mjs",
        "scripts/db-explain-seed.ts",
        tokens,
        "1000",
        String(members),
      ],
      {
        env: { ...process.env, ...appEnv, DB_EXPLAIN_CHILD: "1" },
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    psql("ANALYZE;");

    log(`4/6 next start :${String(PORT)}`);
    const vapid = e2eVapid({ ...process.env, ...appEnv });
    mkdirSync(OUT_DIR, { recursive: true });
    const at = stamp();
    const serverLog = path.join(OUT_DIR, `explain-${at}-server.log`);
    const serverEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...vapid.add,
      ...appEnv,
      NODE_ENV: "production",
    };
    const started = spawn(process.execPath, [NEXT_CLI, "start", "--port", String(PORT)], {
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = started;
    let serverOut = "";
    started.stdout.on("data", (c: Buffer) => (serverOut += c.toString("utf8")));
    started.stderr.on("data", (c: Buffer) => (serverOut += c.toString("utf8")));
    await waitForServer(`http://localhost:${String(PORT)}/`, started);

    log(
      `5/6 k6 launch mix at ${String(rate)} req/s for ${duration}, auto_explain on every statement`,
    );
    psql(
      "SELECT pg_stat_statements_reset();\nSELECT pg_stat_reset();\nALTER SYSTEM SET auto_explain.log_min_duration = 0;\nSELECT pg_reload_conf();\n",
    );
    // A fresh connection sees the reloaded value; anything else means no plan would be logged (first run: 0 plans).
    const minDuration = query("SHOW auto_explain.log_min_duration;").trim();
    if (minDuration !== "0")
      throw new Error(`auto_explain.log_min_duration is ${minDuration} after the reload, not 0`);
    const summaryFile = path.join(OUT_DIR, `explain-${at}-k6.json`);
    const k6 = spawnSync("k6", ["run", "--quiet", "tests/load/launch.js"], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...process.env,
        BASE_URL: `http://localhost:${String(PORT)}`,
        LOAD_TOKENS_FILE: tokens,
        RATE: String(rate),
        DURATION: duration,
        SCAN_RATE: "2",
        SCAN_START: "30s",
        SCAN_DURATION: "90s",
        SUMMARY_FILE: path.resolve(summaryFile),
      },
    });
    const k6Out = `${k6.stdout}${k6.stderr}`;
    writeFileSync(path.join(OUT_DIR, `explain-${at}-k6.log`), k6Out);
    log(`k6 exit ${String(k6.status)} (indicative; thresholds are not this step's verdict)`);
    psql("ALTER SYSTEM RESET auto_explain.log_min_duration;\nSELECT pg_reload_conf();\n");
    started.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 3_000));
    writeFileSync(serverLog, serverOut);

    log("6/6 report");
    const roles = APP_ROLES.map((r) => `'${r}'`).join(",");
    const statements = parseStatements(
      query(`SELECT s.queryid, r.rolname, s.calls, round(s.mean_exec_time::numeric, 4), round(s.total_exec_time::numeric, 3), s.rows, regexp_replace(s.query, '\\s+', ' ', 'g')
        FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid JOIN pg_database d ON d.oid = s.dbid
       WHERE d.datname = 'moz' AND s.toplevel AND r.rolname IN (${roles}) ORDER BY s.calls DESC LIMIT 1000;`),
    );
    const sizes = parseRelSizes(
      query(`SELECT c.relname, greatest(c.reltuples, 0)::bigint FROM pg_class c
       WHERE c.relkind IN ('r', 'p', 'm') AND c.relnamespace = 'public'::regnamespace;`),
    );
    // reltuples, not n_live_tup: pg_stat_reset() above zeroed the live counts with the scan counts.
    const tableStats = parseTableStats(
      query(`SELECT s.relname, coalesce(s.seq_scan, 0), coalesce(s.seq_tup_read, 0), greatest(c.reltuples, 0)::bigint
        FROM pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid WHERE s.schemaname = 'public';`),
    );
    const jsonlog = run(
      "docker",
      ["exec", "-u", "postgres", name, "sh", "-c", 'cat "$PGDATA"/log/*.json'],
      { maxBuffer: 1024 * 1024 * 1024 },
    );
    const entries = parseJsonLog(jsonlog).filter(
      (e) => e.db === "moz" && (APP_ROLES as readonly string[]).includes(e.user),
    );
    const report = buildReport({ statements, entries, sizes, tableStats, roles: APP_ROLES });
    const k6Lines = k6Out
      .split("\n")
      .filter((l) =>
        /^(k6-|\s*(http_reqs|http_req_duration|iterations|dropped_iterations)\b)/.test(l),
      )
      .slice(0, 20);
    const meta = [
      `Run ${new Date().toISOString()} on the laptop: throwaway \`${image}\` (1 GB), launch-tier load seed with ${members.toLocaleString("en-GB")} members, production build (APP_ENV=test) on :${String(PORT)}, k6 \`tests/load/launch.js\` at ${String(rate)} req/s for ${duration} (scans 2/s for 90 s). auto_explain logs every top-level statement with ANALYZE, which slows each one: the times are indicative (CLAUDE.md §3).`,
      `Statements (app roles, top level): ${String(statements.length)}; plans logged: ${String(entries.length)} (${String(entries.filter((e) => e.idFromPlan).length)} matched by their own Query Identifier); tables over 10,000 rows: ${String([...sizes.values()].filter((n) => n > 10_000).length)}.`,
      "",
      "k6:",
      "```",
      ...k6Lines,
      "```",
    ];
    const full = path.join(OUT_DIR, `explain-${at}.md`);
    writeFileSync(full, fullMarkdown(report, meta));
    const summary = summaryMarkdown(report);
    writeFileSync(
      path.join(OUT_DIR, `explain-${at}-summary.md`),
      `${meta.join("\n")}\n\n${summary}\n`,
    );
    console.warn(summary);
    log(`full report: ${full}`);
    return report.verdict.ok ? 0 : 1;
  } finally {
    cleanup();
  }
}

if (isDirectRun(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`[db-explain] FAIL: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
