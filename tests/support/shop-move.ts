/**
 * Test helpers of the shop move (T-34, docs/plans/fu-B-p601tool.md step D): the import's one-off role, and a second
 * database that plays production beside the worker's own, which plays staging.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { type Database, testOwnerDb } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { baseTestUrl, roleUrl, workerDbName } from "./db";

const sqlFile = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, "..", "..", "infra", "postgres", name), "utf8");
export const ROLE_SQL = sqlFile("shop-import-role.sql");
export const DROP_ROLE_SQL = sqlFile("shop-import-role-drop.sql");
export const IMPORT_ROLE = "moz_shop_import";

const urlOf = (database: string): string => {
  const u = new URL(baseTestUrl());
  u.pathname = `/${database}`;
  return u.toString();
};
export const ownDatabase = (): string => workerDbName(process.env.VITEST_POOL_ID ?? "1");

async function asSuperuser<T>(database: string, fn: (q: postgres.Sql) => Promise<T>): Promise<T> {
  const q = postgres(urlOf(database), { max: 1, onnotice: () => {} });
  try {
    return await fn(q);
  } finally {
    await q.end();
  }
}
export const runAsSuperuser = (database: string, text: string): Promise<void> =>
  asSuperuser(database, async (q) => {
    await q.unsafe(text);
  });

export const roleExists = (): Promise<boolean> =>
  asSuperuser("postgres", async (q) => {
    const [row] = await q<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ${IMPORT_ROLE}`;
    return row?.n === 1;
  });

/** Any number no other advisory lock on the test cluster uses (`postgres` database). */
const ROLE_LOCK = 7_310_601;

/** Takes away whatever a killed test run left: a role can't be dropped while another database still grants to it. */
async function clearLeftover(q: postgres.Sql): Promise<void> {
  const held = await q<{ name: string }[]>`
    SELECT DISTINCT d.datname AS name FROM pg_shdepend s JOIN pg_database d ON d.oid = s.dbid
    WHERE s.refobjid = (SELECT oid FROM pg_roles WHERE rolname = ${IMPORT_ROLE})`;
  for (const { name } of held) await runAsSuperuser(name, `DROP OWNED BY ${IMPORT_ROLE}`);
  await runAsSuperuser("postgres", DROP_ROLE_SQL);
}

/**
 * Runs `fn` while no other test process uses the role. A role belongs to the whole cluster, and every worker (and every
 * checkout on this laptop) shares it: the lock is held on its own connection, so a killed process lets go of it.
 * Whatever `fn` leaves is dropped, also when it throws.
 */
export function withRoleLock<T>(fn: () => Promise<T>): Promise<T> {
  return asSuperuser("postgres", async (q) => {
    await q`SELECT pg_advisory_lock(${ROLE_LOCK})`;
    await clearLeftover(q);
    try {
      return await fn();
    } finally {
      await clearLeftover(q);
    }
  });
}

/** The role as the host script gives it to one command: made right before, dropped right after. */
export const withImportRole = <T>(database: string, fn: () => Promise<T>): Promise<T> =>
  withRoleLock(async () => {
    await runAsSuperuser(database, ROLE_SQL);
    try {
      return await fn();
    } finally {
      await runAsSuperuser(database, DROP_ROLE_SQL);
      // Asked while the lock is held: another test process may make the role right after.
      if (await roleExists()) throw new Error("the import role is still there");
    }
  });

type Pools = { app: Database; auth: Database; system: Database };
type Globals = { __mozDbs?: Partial<Pools> | undefined; __mozOwnerDb?: Database | undefined };
const globals = globalThis as unknown as Globals;

const connect = (url: string): Database =>
  drizzle(
    postgres(url, {
      max: 3,
      prepare: false,
      onnotice: () => {},
      connection: { statement_timeout: 15_000, idle_in_transaction_session_timeout: 15_000 },
    }),
    { schema, casing: "snake_case", logger: false },
  );

export type Production = {
  readonly name: string;
  readonly owner: Database;
  /** Runs `fn` with every pool of the app, and the fixtures' owner connection, on this database. */
  use: <T>(fn: () => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

/**
 * A second, empty, migrated database, cloned from this worker's own. Call it in `beforeAll`, before the first query of
 * the file: a database with open connections can't be cloned.
 */
export async function openProduction(): Promise<Production> {
  const source = ownDatabase();
  const name = `${source}_production`;
  const drop = `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`;
  await runAsSuperuser("postgres", drop);
  await runAsSuperuser("postgres", `CREATE DATABASE "${name}" TEMPLATE "${source}"`);
  const pools: Pools = {
    app: connect(roleUrl(name, "moz_app")),
    auth: connect(roleUrl(name, "moz_auth")),
    system: connect(roleUrl(name, "moz_worker")),
  };
  const owner = connect(urlOf(name));
  return {
    name,
    owner,
    async use(fn) {
      const before = { dbs: globals.__mozDbs, owner: globals.__mozOwnerDb };
      globals.__mozDbs = pools;
      globals.__mozOwnerDb = owner;
      try {
        return await fn();
      } finally {
        globals.__mozDbs = before.dbs;
        globals.__mozOwnerDb = before.owner;
      }
    },
    async close() {
      await Promise.all([...Object.values(pools), owner].map((d) => d.$client.end({ timeout: 5 })));
      await runAsSuperuser("postgres", drop);
    },
  };
}

/** Every row of every table as text, by table: what a run must leave exactly as it was. */
export async function everything(d: Database = testOwnerDb()): Promise<Map<string, string[]>> {
  const names = await d.$client<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> 'spatial_ref_sys' ORDER BY 1`;
  const out = new Map<string, string[]>();
  for (const { name } of names) {
    const rows = await d.$client<{ row: string }[]>`
      SELECT t::text AS row FROM ${d.$client(name)} t ORDER BY 1`;
    out.set(
      name,
      rows.map((r) => r.row),
    );
  }
  return out;
}

/** What the test cluster's server wrote to its log since `since` (its container publishes the test URL's port). */
export function serverLog(since: Date): string {
  const port = new URL(baseTestUrl()).port || "5432";
  const docker = (...args: string[]) => {
    const r = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`docker ${args[0] ?? ""} failed`);
    return r;
  };
  const [id] = docker("ps", "--filter", `publish=${port}`, "--format", "{{.ID}}").stdout.split(
    "\n",
  );
  if (!id) throw new Error("the test Postgres container wasn't found");
  const r = docker("logs", "--since", since.toISOString(), id);
  return r.stdout + r.stderr;
}
