import type { DbRole } from "@/server/db/client";
import { observeQueries, testOwnerDb } from "@/server/db/client";

export { unkeyedScans } from "./plan-scan";

/**
 * EXPLAIN a statement the way the app really ran it (C-312, KI-358): under the role of the pool that sent it and, for
 * the `moz_app` pool, under the RLS settings its transaction set. EXPLAIN on the owner connection skips RLS, and a
 * plan without the policies can use an index the real one can't: `pr.id::text || ':earn'` was a 0.1 ms index probe
 * as the owner and a 300k-row ledger scan as `moz_app` (P4-08 fraud latency p95 79 s on staging).
 */

/** The four settings `applySettings` (src/server/repos/_base.ts) sends first in every scoped transaction. */
export type RlsSettings = readonly [
  scope: string,
  userId: string,
  shopId: string,
  viewSessionId: string,
];

export type SeenStatement = {
  query: string;
  params: unknown[];
  role: DbRole;
  /** The `moz_app` transaction's settings when this statement ran (null: system/auth pools, or none seen). */
  settings: RlsSettings | null;
};

const ROLE_NAME: Record<DbRole, string> = {
  app: "moz_app",
  auth: "moz_auth",
  system: "moz_worker",
};
const SETTINGS = /set_config\('app\.scope'/i;

type Unsafe = { unsafe: (q: string, params?: unknown[]) => Promise<Record<string, unknown>[]> };
type PgClient = Unsafe & { begin: <T>(fn: (tx: Unsafe) => Promise<T>) => Promise<T> };
const owner = (): PgClient => (testOwnerDb() as unknown as { $client: PgClient }).$client;

/**
 * Every data statement `run` sends (select/insert/update/delete/with), with its role and RLS settings. Assumes `run`
 * awaits its statements one after another (a job or a repo read), so the last `app.scope` settings seen belong to the
 * `moz_app` statements that follow them.
 */
export async function recordStatements(run: () => Promise<unknown>): Promise<SeenStatement[]> {
  const seen: SeenStatement[] = [];
  let settings: RlsSettings | null = null;
  const stop = observeQueries((query, params, role) => {
    if (SETTINGS.test(query)) {
      settings = params.map(String) as unknown as RlsSettings;
      return;
    }
    if (!/^\s*(select|insert|update|delete|with)\b/i.test(query) || /set_config\(/i.test(query))
      return;
    seen.push({ query, params: [...params], role, settings: role === "app" ? settings : null });
  });
  try {
    await run();
  } finally {
    stop();
  }
  return seen;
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
 */
export async function explainAs(
  stmt: SeenStatement,
  opts: { forceIndex?: boolean; grown?: readonly string[] } = {},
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
      await tx.unsafe(`SET LOCAL ROLE ${ROLE_NAME[stmt.role]}`);
      if (stmt.settings) {
        await tx.unsafe(
          "SELECT set_config('app.scope', $1, true), set_config('app.user_id', $2, true), set_config('app.shop_id', $3, true), set_config('app.view_session_id', $4, true)",
          [...stmt.settings],
        );
      }
      const rows = await tx.unsafe(`EXPLAIN ${stmt.query}`, stmt.params);
      plan = rows.map((r) => String(r["QUERY PLAN"])).join("\n");
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
  return plan;
}
