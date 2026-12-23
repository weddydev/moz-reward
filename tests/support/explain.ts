import { observeQueries, testOwnerDb } from "@/server/db/client";
import { env } from "@/server/env";
import { type SeenStatement, statementLog } from "./statement-log";

export { unkeyedScans } from "./plan-scan";
export type { RlsSettings, SeenStatement } from "./statement-log";

/**
 * EXPLAIN a statement the way the app really ran it (C-312, KI-358): under the role of the pool that sent it and, for
 * the `moz_app` pool, under the RLS settings its transaction set. EXPLAIN on the owner connection skips RLS, and a
 * plan without the policies can use an index the real one can't: `pr.id::text || ':earn'` was a 0.1 ms index probe
 * as the owner and a 300k-row ledger scan as `moz_app` (P4-08 fraud latency p95 79 s on staging).
 */

type Unsafe = { unsafe: (q: string, params?: unknown[]) => Promise<Record<string, unknown>[]> };
type PgClient = Unsafe & { begin: <T>(fn: (tx: Unsafe) => Promise<T>) => Promise<T> };
const owner = (): PgClient => (testOwnerDb() as unknown as { $client: PgClient }).$client;

/** The login of the pool that sent a statement, from its own URL (the tests' URLs name the real roles). */
function loginOf(role: SeenStatement["role"]): string {
  const e = env();
  const url = {
    app: e.DATABASE_URL,
    auth: e.DATABASE_URL_AUTH,
    system: e.DATABASE_URL_WORKER,
  }[role];
  if (!url) throw new Error(`explainAs: no database URL for the "${role}" pool`);
  return decodeURIComponent(new URL(url).username);
}

/** A role, setting or index name that goes into the SQL text: plain identifiers only. */
function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`explainAs: not a plain name: ${name}`);
  return name;
}

/**
 * Every data statement `run` sends (select/insert/update/delete/with), with its role and RLS settings. `run` must
 * await one transaction at a time: two scopes opened together are refused (`statementLog`).
 */
export async function recordStatements(run: () => Promise<unknown>): Promise<SeenStatement[]> {
  const log = statementLog();
  const stop = observeQueries(log.observe);
  try {
    await run();
  } finally {
    stop();
  }
  return log.finish();
}

/** Rows a `grown` table is planned with: far past the size where a whole-index walk can tie with a probe. */
const GROWN_ROWS = 1_000_000;

/**
 * The plan text of `stmt` as its own role saw it, in a transaction that is always rolled back. `forceIndex` turns
 * off sequential scans, so a plan that still shows `Seq Scan on <table>` has no index path for it at all. The pool's
 * session settings (`DB_SESSION`) and a view-as transaction's read-only mode aren't replayed: neither changes a plan.
 *
 * `grown` plans as if each named table held at least `GROWN_ROWS` rows (its statistics change inside the same
 * transaction, so nothing stays). On a near-empty table a walk over a whole index costs the same as a keyed probe, and
 * whichever the planner picks says nothing about the query (KI-373); on a grown one it takes the key wherever it can.
 *
 * `analyze` runs the statement (EXPLAIN ANALYZE, BUFFERS) after `analyze` unmeasured runs on the same connection, whose
 * first plans pay the catalogue lookups. `as` plans as another role: the owner of a SECURITY DEFINER function, for a
 * statement of its body. `off` turns planner settings off (a function's own `SET enable_… = off`), and `without` drops
 * indexes first; both end with the transaction.
 */
export async function explainAs(
  stmt: SeenStatement,
  opts: {
    forceIndex?: boolean;
    grown?: readonly string[];
    analyze?: number;
    as?: string;
    off?: readonly string[];
    without?: readonly string[];
  } = {},
): Promise<string> {
  // An app statement without its settings would be planned without the RLS walls it ran behind (KI-358's blind spot).
  if (stmt.role === "app" && !stmt.settings)
    throw new Error(
      `explainAs: no RLS settings recorded for this moz_app statement: ${stmt.query}`,
    );
  const rollback = new Error("explainAs: roll back");
  let plan = "";
  try {
    await owner().begin(async (tx) => {
      if (opts.forceIndex) await tx.unsafe("SET LOCAL enable_seqscan = off");
      if (opts.grown) {
        // The planner scales `reltuples / relpages` by the file's real size, so both are set.
        const set = await tx.unsafe(
          `UPDATE pg_class SET relpages = greatest(pg_relation_size(oid) / current_setting('block_size')::int, 1)::int,
             reltuples = greatest(reltuples, ${String(GROWN_ROWS)})
           WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname = ANY($1) RETURNING relname`,
          [opts.grown],
        );
        if (set.length !== opts.grown.length)
          throw new Error(`explainAs: not all plain tables: ${opts.grown.join(", ")}`);
      }
      for (const name of opts.off ?? []) await tx.unsafe(`SET LOCAL ${ident(name)} = off`);
      for (const name of opts.without ?? []) await tx.unsafe(`DROP INDEX ${ident(name)}`);
      await tx.unsafe(`SET LOCAL ROLE ${ident(opts.as ?? loginOf(stmt.role))}`);
      if (stmt.settings) {
        await tx.unsafe(
          "SELECT set_config('app.scope', $1, true), set_config('app.user_id', $2, true), set_config('app.shop_id', $3, true), set_config('app.view_session_id', $4, true)",
          [...stmt.settings],
        );
      }
      for (let i = 0; i < (opts.analyze ?? 0); i += 1) await tx.unsafe(stmt.query, stmt.params);
      const explain = opts.analyze === undefined ? "EXPLAIN" : "EXPLAIN (ANALYZE, BUFFERS)";
      const rows = await tx.unsafe(`${explain} ${stmt.query}`, stmt.params);
      plan = rows.map((r) => String(r["QUERY PLAN"])).join("\n");
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
  return plan;
}

/** A plan's measured time in ms (`analyze`); NaN when the plan has none, which fails every limit. */
export const executionMs = (plan: string): number =>
  Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? Number.NaN);
