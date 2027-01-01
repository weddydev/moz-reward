/**
 * Integration-test database isolation (TESTING §6):
 *  - `<base>_template` is migrated once per run,
 *  - each Vitest worker gets `<base>_w<poolId>` cloned from the template,
 *  - every test file starts with all app tables truncated.
 */
import path from "node:path";
import postgres from "postgres";
import { ensureLocalLoginRoles, RLS_ROLES, runMigrations } from "../../src/server/db/migrate";

export const INTEGRATION_WORKERS = 4;

function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export function baseTestUrl(): string {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is not set (see .env.example)");
  return url;
}

/**
 * Each Stryker test-runner process (`STRYKER_MUTATOR_WORKER`, set by Stryker per child) runs its own global setup, so
 * it gets its own template and worker databases: with shared names one process's `DROP DATABASE … WITH (FORCE)`
 * ended another's connections (57P01) and the mutants it was testing read "RuntimeError" (KI-228).
 */
const strykerSuffix = (): string => {
  const w = process.env.STRYKER_MUTATOR_WORKER;
  return w && /^\d+$/.test(w) ? `_s${w}` : "";
};
const baseName = (): string => `${new URL(baseTestUrl()).pathname.slice(1)}${strykerSuffix()}`;
export const templateName = (): string => `${baseName()}_template`;
export const workerDbName = (poolId: string | number): string => `${baseName()}_w${poolId}`;
export const workerDbUrl = (poolId: string | number): string =>
  withDatabase(baseTestUrl(), workerDbName(poolId));

type RlsRole = (typeof RLS_ROLES)[number];

/**
 * The test databases' URL for one of the RLS roles (P0-20): same host as DATABASE_URL_TEST, role and password
 * as in the developer's DATABASE_URL* (`.env.example` defaults), or role:role.
 */
export function roleUrl(db: string, role: RlsRole): string {
  const u = new URL(withDatabase(baseTestUrl(), db));
  u.username = role;
  u.password = rolePassword(role);
  return u.toString();
}

const ROLE_ENV: Record<RlsRole, string> = {
  moz_app: "DATABASE_URL",
  moz_auth: "DATABASE_URL_AUTH",
  moz_worker: "DATABASE_URL_WORKER",
};

function rolePassword(role: RlsRole): string {
  const configured = process.env[ROLE_ENV[role]];
  if (configured) {
    const u = new URL(configured);
    if (decodeURIComponent(u.username) === role) return decodeURIComponent(u.password);
  }
  return role;
}

export const workerRoleUrl = (poolId: string | number, role: RlsRole): string =>
  roleUrl(workerDbName(poolId), role);

/** Cluster-wide: the RLS roles can log in with the passwords the test URLs use. */
export async function ensureTestRoles(): Promise<void> {
  const urls = RLS_ROLES.map((r) => roleUrl(templateName(), r));
  await admin((sql) => ensureLocalLoginRoles(sql, urls));
}

async function admin<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(withDatabase(baseTestUrl(), "postgres"), { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

/** Fails fast with a friendly message when Docker/Postgres isn't running. */
export async function assertDatabaseReachable(): Promise<void> {
  try {
    await admin((sql) => sql`select 1`);
  } catch {
    throw new Error(
      "Postgres is not reachable. Start Docker Desktop, then run `pnpm services:up`.",
    );
  }
}

/** Any number on the test cluster that no other advisory lock uses: serialises the global setups below. */
const SETUP_LOCK = 7_310_228;

/**
 * Runs `fn` while holding a cluster-wide advisory lock on its own connection: migrations and the login roles are
 * cluster-wide (`CREATE ROLE`), so two setups at once (Stryker's runner processes) raced to 23505 (KI-228).
 */
async function withSetupLock<T>(fn: () => Promise<T>): Promise<T> {
  const sql = postgres(withDatabase(baseTestUrl(), "postgres"), { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${SETUP_LOCK})`;
    return await fn();
  } finally {
    await sql.end();
  }
}

/** First key of the run lock's pair (the second is the databases' name); no other advisory lock uses it. */
const RUN_LOCK = 7_310_229;

/**
 * Takes the test databases for this run, or throws at once when another run has them (KI-275): two checkouts on one
 * machine share their names, and the second run's setup used to drop them under the first. The lock lives on its own
 * connection, so a run that dies frees it. Call the returned function when the run is over.
 */
export async function lockTestDatabases(name = baseName()): Promise<() => Promise<void>> {
  const sql = postgres(withDatabase(baseTestUrl(), "postgres"), {
    max: 1,
    max_lifetime: null, // the lock is the connection's: never recycled
    onnotice: () => {},
    // Names this run to the next one (Postgres keeps 63 bytes).
    connection: {
      application_name: `${path.basename(process.cwd()).slice(0, 40)}, process ${String(process.pid)}`,
    },
  });
  try {
    const [row] = await sql<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${RUN_LOCK}::int, hashtext(${name})) as locked`;
    if (row?.locked) return () => sql.end();
    const [holder] = await sql<{ name: string }[]>`
      select a.application_name as name from pg_locks l join pg_stat_activity a using (pid)
       where l.locktype = 'advisory' and l.granted and l.classid = ${RUN_LOCK}::int::oid
         and l.objid = (hashtext(${name})::bigint & 4294967295)::oid`;
    throw new Error(
      `Another integration run is using the test databases (${holder?.name ?? "just finished"}). ` +
        "Wait for it to finish, then run this again (KI-275).",
    );
  } catch (err) {
    await sql.end();
    throw err;
  }
}

/** (Re)builds the template DB with all migrations, then (re)creates one DB per worker from it. */
export async function prepareWorkerDatabases(workers = INTEGRATION_WORKERS): Promise<void> {
  await withSetupLock(() => buildWorkerDatabases(workers));
}

async function buildWorkerDatabases(workers: number): Promise<void> {
  const template = templateName();
  await admin(async (sql) => {
    for (let i = 1; i <= workers; i++)
      await sql.unsafe(`DROP DATABASE IF EXISTS "${workerDbName(i)}" WITH (FORCE)`);
    await sql.unsafe(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`);
    await sql.unsafe(`CREATE DATABASE "${template}"`);
  });
  await runMigrations(withDatabase(baseTestUrl(), template));
  await addLastMonthAuditPartition(withDatabase(baseTestUrl(), template));
  await ensureTestRoles();
  await admin(async (sql) => {
    for (let i = 1; i <= workers; i++)
      await sql.unsafe(`CREATE DATABASE "${workerDbName(i)}" TEMPLATE "${template}"`);
  });
}

/**
 * KI-402: a fresh database has audit partitions from this month on, so a test row dated "two hours ago" had nowhere to
 * go in the first hours (UTC) of a month. A live database always holds last month's; made as 0077 makes one.
 */
async function addLastMonthAuditPartition(url: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`
      SET TIME ZONE 'UTC';
      DO $$
      DECLARE
        m date := (date_trunc('month', now()) - interval '1 month')::date;
        part text := 'audit_logs_' || to_char(m, 'YYYYMM');
      BEGIN
        EXECUTE format('CREATE TABLE public.%I PARTITION OF public.audit_logs FOR VALUES FROM (%L) TO (%L)',
          part, m::text || ' 00:00:00+00', (m + interval '1 month')::date::text || ' 00:00:00+00');
        EXECUTE format('ALTER TABLE public.%I OWNER TO moz_partitions', part);
        EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, moz_app, moz_auth, moz_worker', part);
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', part);
        EXECUTE format('CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON public.%I '
          'FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation()', part);
      END $$;`);
  } finally {
    await sql.end();
  }
}

export const e2eDbName = (): string => `${baseName()}_e2e`;
export const e2eDbUrl = (): string => withDatabase(baseTestUrl(), e2eDbName());

/** Fresh, fully migrated database for the E2E server (run only when that server is being started). */
export async function prepareE2eDatabase(): Promise<void> {
  await assertDatabaseReachable();
  const name = e2eDbName();
  await admin(async (sql) => {
    await sql.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await sql.unsafe(`CREATE DATABASE "${name}"`);
  });
  await runMigrations(e2eDbUrl());
  await ensureTestRoles();
}

/** Empties every app table (triggers disabled for the session so append-only tables can be reset). */
export async function truncateAll(url: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await sql<{ tablename: string }[]>`
      select tablename from pg_tables
      where schemaname = 'public' and tablename not in ('spatial_ref_sys')`;
    if (rows.length === 0) return;
    const list = rows.map((r) => `"public"."${r.tablename}"`).join(", ");
    await sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = replica");
      await tx.unsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
    });
  } finally {
    await sql.end();
  }
}
