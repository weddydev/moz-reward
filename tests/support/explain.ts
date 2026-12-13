import type { DbRole } from "@/server/db/client";
import { observeQueries, testOwnerDb } from "@/server/db/client";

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

/**
 * The plan text of `stmt` as its own role saw it, in a transaction that is always rolled back. `forceIndex` turns
 * off sequential scans, so a plan that still shows `Seq Scan on <table>` has no index path for it at all.
 */
export async function explainAs(
  stmt: SeenStatement,
  opts: { forceIndex?: boolean } = {},
): Promise<string> {
  const rollback = new Error("explainAs: roll back");
  let plan = "";
  try {
    await owner().begin(async (tx) => {
      if (opts.forceIndex) await tx.unsafe("SET LOCAL enable_seqscan = off");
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

/**
 * The scan nodes of `plan` that read one of `tables` without a key: a `Seq Scan`, or an index/bitmap scan with no
 * `Index Cond` / `Recheck Cond` (a walk over the whole index, as `forceIndex` produces when no key can be used). Each
 * entry is the node's header line; empty = every read of those tables is a keyed lookup.
 */
export function unkeyedScans(plan: string, tables: readonly string[]): string[] {
  const lines = plan.split("\n");
  const on = new RegExp(`\\bon (${tables.join("|")})\\b`);
  const isNode = (l: string) => /^\s*(->\s+)?[A-Z][^(]*? {2}\(cost=/.test(l);
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!isNode(line) || !on.test(line) || !/Scan/.test(line)) return;
    if (/Seq Scan/.test(line)) return void out.push(line.trim());
    const details: string[] = [];
    for (let j = i + 1; j < lines.length && !isNode(lines[j] as string); j += 1)
      details.push(lines[j] as string);
    if (!details.some((d) => /^\s*(Index Cond|Recheck Cond):/.test(d))) out.push(line.trim());
  });
  return out;
}
