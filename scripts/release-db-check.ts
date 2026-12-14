/**
 * `pnpm db:release-check` (P2-A close, KI-120): the staging/production database steps of a release, run on a
 * throwaway Postgres. CI and local `db:migrate` run as the superuser, which skips ownership and schema-CREATE
 * checks; a release migrates as the non-superuser `moz_owner` and seeds as `moz_worker`, so a migration or a
 * grant change can pass every test and still fail at the release (0042 did, KI-120). This runs the release's
 * order (infra/host/moz-deploy `cmd_release`): bootstrap.sql as the superuser, the owner's password, every
 * migration as moz_owner over `--url-stdin`, bootstrap again (drops the 0009 shim), then the demo seed and
 * `--reset` as moz_worker. Passwords are generated per run and travel on stdin or in the child's environment,
 * never in argv. The container is removed whatever happens.
 */
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDirectRun } from "../src/lib/is-direct-run";

export const RELEASE_STEPS = [
  "bootstrap",
  "owner password",
  "migrate as moz_owner",
  "bootstrap again",
  "seed as moz_worker",
  "seed --reset as moz_worker",
  "audit guards on a child partition",
  "RLS sweep as the real moz_owner",
] as const;

/**
 * P2-13 step F2 (plan §7 [1]): after the release's migrations, the append-only guards fire on an `audit_logs`
 * partition itself, not only through the parent: UPDATE and DELETE (the parent's row trigger, cloned) and TRUNCATE
 * (each partition's own statement trigger). Run as the superuser, which skips privileges and RLS, so only the
 * triggers can refuse; any of the three succeeding fails the check.
 */
export const AUDIT_CHILD_GUARD_SQL = String.raw`\c moz
DO $$
DECLARE
  part text := 'audit_logs_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMM');
  row_id uuid := gen_random_uuid();
  op text;
BEGIN
  INSERT INTO public.audit_logs (id, actor_role, action, entity) VALUES (row_id, 'system', 'release.guard_check', 'release');
  FOREACH op IN ARRAY ARRAY['UPDATE', 'DELETE', 'TRUNCATE'] LOOP
    BEGIN
      IF op = 'UPDATE' THEN
        EXECUTE format('UPDATE public.%I SET action = %L WHERE id = %L', part, 'tampered', row_id);
      ELSIF op = 'DELETE' THEN
        EXECUTE format('DELETE FROM public.%I WHERE id = %L', part, row_id);
      ELSE
        EXECUTE format('TRUNCATE public.%I', part);
      END IF;
      RAISE EXCEPTION 'audit guard missing: % on % succeeded', op, part USING ERRCODE = 'P0001';
    EXCEPTION WHEN restrict_violation THEN
      NULL;
    END;
  END LOOP;
END;
$$;
`;

/**
 * P5-07 (criterion 2, design check LOW-13): RLS proven on the real table owner. In local and CI tests the tables
 * belong to the superuser `moz`, which skips RLS, so only this check runs as the release's own `moz_owner` (made by
 * bootstrap.sql, owner of everything the migrations created, not a superuser, no BYPASSRLS). First, as the
 * superuser, the seed must have left rows in at least OWNER_SWEEP_MIN_SEEDED RLS tables (so "0 rows" below means
 * something). Then, logged in as moz_owner with no `app.*` scope set: every RLS table (partitions are reached through
 * their parent) is forced and, when moz_owner owns it, reads 0 rows; one owned by a definer-owner role must have a
 * NOLOGIN owner (no connection as that owner can exist).
 *
 * moz_owner also holds the ~30 NOLOGIN definer-owner roles (moz_rls, moz_invite…; bootstrap.sql, WITH ADMIN OPTION
 * so migrations can hand objects over) and inherits their rights, including their own `USING (true)` policies: through
 * those it reads ~75 RLS tables (P5-07 step B finding, plan §10 "B finding"; the migrations add their own inheriting
 * `GRANT … TO CURRENT_USER` rows beside bootstrap's). This throwaway database is the only
 * place the superuser turns that inheritance off (`INHERIT FALSE`) before the sweep, so the sweep proves what FORCE
 * does for the owner itself; the inherited path is tracked as its own fix, not hidden by this check.
 */
export const OWNER_SWEEP_MIN_SEEDED = 15;
export const OWNER_SWEEP_SEEDED_SQL = String.raw`\c moz
DO $$
DECLARE
  r record;
  n bigint;
  seeded int := 0;
BEGIN
  FOR r IN
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT c.relispartition
  LOOP
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM public.%I LIMIT 1) t', r.name) INTO n;
    seeded := seeded + n::int;
  END LOOP;
  IF seeded < ${String(OWNER_SWEEP_MIN_SEEDED)} THEN
    RAISE EXCEPTION 'owner sweep would prove nothing: only % RLS tables hold rows after the seed (OWNER_SWEEP_MIN_SEEDED)', seeded;
  END IF;
  -- The owner itself, not the definer roles it holds: inheritance off on this throwaway database only. Every
  -- membership row, whoever granted it (bootstrap.sql's, and the migrations' own 'GRANT … TO CURRENT_USER').
  FOR r IN
    SELECT m.roleid::regrole::text AS role, m.grantor::regrole::text AS grantor
      FROM pg_auth_members m WHERE m.member = 'moz_owner'::regrole
  LOOP
    EXECUTE format('GRANT %s TO moz_owner WITH INHERIT FALSE GRANTED BY %s', r.role, r.grantor);
  END LOOP;
END;
$$;
`;
export const OWNER_SWEEP_SQL = String.raw`DO $$
DECLARE
  r record;
  n bigint;
  swept int := 0;
  nologin_owned int := 0;
BEGIN
  IF current_user <> 'moz_owner' THEN
    RAISE EXCEPTION 'owner sweep must log in as moz_owner, not %', current_user;
  END IF;
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'moz_owner is a superuser or bypasses RLS';
  END IF;
  IF coalesce(current_setting('app.scope', true), '') <> '' THEN
    RAISE EXCEPTION 'owner sweep must run with no app scope set';
  END IF;
  FOR r IN
    SELECT c.relname AS name, c.relforcerowsecurity AS forced, c.relowner AS owner
      FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT c.relispartition
     ORDER BY c.relname
  LOOP
    IF NOT r.forced THEN
      RAISE EXCEPTION 'RLS is not forced on %: its owner would read every row', r.name;
    END IF;
    IF r.owner <> 'moz_owner'::regrole THEN
      -- A table handed to a definer-owner role (audit_logs, notifications: moz_partitions) can't be read by a
      -- connection as its owner at all: the role must not log in.
      IF (SELECT rolcanlogin FROM pg_roles WHERE oid = r.owner) THEN
        RAISE EXCEPTION '% is owned by %, a role that can log in', r.name, r.owner::regrole;
      END IF;
      nologin_owned := nologin_owned + 1;
      CONTINUE;
    END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', r.name) INTO n;
    IF n <> 0 THEN
      RAISE EXCEPTION 'the owner moz_owner reads % rows of % with no scope set; policies that apply to it: %; inheriting memberships: %',
        n, r.name,
        (SELECT coalesce(string_agg(p.policyname || ' to ' || array_to_string(p.roles, ','), '; '), 'none')
           FROM pg_policies p
          WHERE p.schemaname = 'public' AND p.tablename = r.name
            AND EXISTS (SELECT 1 FROM unnest(p.roles) x
                         WHERE x = 'public' OR pg_has_role('moz_owner', x::text, 'USAGE'))),
        (SELECT coalesce(string_agg(m.roleid::regrole::text, ','), 'none')
           FROM pg_auth_members m WHERE m.member = 'moz_owner'::regrole AND m.inherit_option);
    END IF;
    swept := swept + 1;
  END LOOP;
  IF swept < 50 THEN
    RAISE EXCEPTION 'owner sweep found only % RLS tables', swept;
  END IF;
  RAISE NOTICE 'owner sweep: % RLS tables, 0 rows each as moz_owner; % owned by NOLOGIN definer roles', swept, nologin_owned;
END;
$$;
`;

const SAFE = /^[A-Za-z0-9._~-]{1,128}$/;

function safe(pw: string): string {
  if (!SAFE.test(pw)) throw new Error("passwords must be URL-safe characters only");
  return pw;
}

/** The header moz-deploy's `run_bootstrap` puts in front of bootstrap.sql (staging: Umami off). */
export function bootstrapHeader(pw: { app: string; auth: string; worker: string }): string {
  return [
    "SET log_statement = 'none';",
    "SET log_min_error_statement = 'panic';",
    `\\set app_password '${safe(pw.app)}'`,
    `\\set auth_password '${safe(pw.auth)}'`,
    `\\set worker_password '${safe(pw.worker)}'`,
    "\\set with_umami off",
    "",
  ].join("\n");
}

export function ownerUrl(password: string, port: number, role = "moz_owner"): string {
  return `postgres://${role}:${safe(password)}@127.0.0.1:${String(port)}/moz`;
}

/** The local/CI Postgres image (infra/docker-compose.dev.yml), so this check runs on the same build. */
export function devPostgresImage(compose: string): string {
  const m = /^ {2}postgres:\n(?:^ {4}.*\n|^\s*#.*\n|^\s*\n)*?^ {4}image: (\S+)/m.exec(compose);
  if (!m?.[1]) throw new Error("no postgres image in infra/docker-compose.dev.yml");
  return m[1];
}

function run(
  cmd: string,
  args: string[],
  opts: SpawnSyncOptions & { input?: string } = {},
): string {
  // stdout/stderr are null for an inherited stream, whatever the types say.
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts }) as {
    status: number | null;
    stdout: string | null;
    stderr: string | null;
  };
  if (r.status !== 0) {
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-60).join("\n");
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${String(r.status)}):\n${out}`);
  }
  return r.stdout ?? "";
}

function waitReady(name: string): void {
  // The postgis image restarts once after its init scripts: wait for "init process complete", then a query.
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
    if (`${logs.stdout}${logs.stderr}`.includes("PostgreSQL init process complete")) {
      const q = spawnSync(
        "docker",
        ["exec", "-u", "postgres", name, "psql", "-XAtqc", "select 1"],
        {
          encoding: "utf8",
        },
      );
      if (q.status === 0 && q.stdout.trim() === "1") return;
    }
    spawnSync("sleep", ["1"]);
  }
  throw new Error(`throwaway Postgres ${name} not ready within 120 s`);
}

function main(): void {
  const image = devPostgresImage(readFileSync("infra/docker-compose.dev.yml", "utf8"));
  const bootstrap = readFileSync("infra/postgres/bootstrap.sql", "utf8");
  const pw = {
    super: randomBytes(18).toString("hex"),
    owner: randomBytes(18).toString("hex"),
    app: randomBytes(18).toString("hex"),
    auth: randomBytes(18).toString("hex"),
    worker: randomBytes(18).toString("hex"),
  };
  const name = `moz-release-db-${randomBytes(4).toString("hex")}`;
  const psql = (input: string): string =>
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
        "-d",
        "postgres",
      ],
      {
        input,
      },
    );
  const step = (i: number): void => {
    console.warn(
      `[release-db] ${String(i + 1)}/${String(RELEASE_STEPS.length)} ${RELEASE_STEPS[i] ?? ""}`,
    );
  };

  run(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-e",
      "POSTGRES_PASSWORD",
      "-p",
      "127.0.0.1::5432",
      image,
    ],
    {
      env: { ...process.env, POSTGRES_PASSWORD: pw.super },
    },
  );
  try {
    waitReady(name);
    const port = Number(
      run("docker", ["port", name, "5432/tcp"]).trim().split("\n")[0]?.split(":").pop(),
    );
    if (!Number.isInteger(port) || port <= 0)
      throw new Error("could not read the throwaway Postgres port");

    step(0);
    psql(bootstrapHeader(pw) + bootstrap);
    step(1);
    psql(
      `SET log_statement = 'none';\n\\set owner_password '${safe(pw.owner)}'\nALTER ROLE moz_owner PASSWORD :'owner_password';\n`,
    );
    step(2);
    run("pnpm", ["-s", "exec", "tsx", "src/server/db/migrate.ts", "--url-stdin"], {
      input: `${ownerUrl(pw.owner, port)}\n`,
      stdio: ["pipe", "inherit", "pipe"],
    });
    step(3);
    psql(bootstrapHeader(pw) + bootstrap);
    const seedEnv = {
      ...process.env,
      DATABASE_URL: ownerUrl(pw.app, port, "moz_app"),
      DATABASE_URL_AUTH: ownerUrl(pw.auth, port, "moz_auth"),
      DATABASE_URL_WORKER: ownerUrl(pw.worker, port, "moz_worker"),
      DATABASE_URL_MIGRATIONS: ownerUrl(pw.owner, port),
    };
    step(4);
    run("pnpm", ["-s", "db:seed"], { env: seedEnv });
    step(5);
    run("pnpm", ["-s", "db:seed", "--reset"], { env: seedEnv });
    step(6);
    psql(AUDIT_CHILD_GUARD_SQL);
    step(7);
    psql(OWNER_SWEEP_SEEDED_SQL);
    // A real password login as moz_owner over TCP (the password travels in the child's environment, never argv).
    run(
      "docker",
      [
        "exec",
        "-i",
        "-e",
        "PGPASSWORD",
        name,
        "psql",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-U",
        "moz_owner",
        "-d",
        "moz",
      ],
      { input: OWNER_SWEEP_SQL, env: { ...process.env, PGPASSWORD: pw.owner } },
    );
    console.warn(
      "[release-db] PASS: bootstrap, migrations as moz_owner, the seed as moz_worker, the audit partition guards and the RLS sweep as moz_owner all succeeded",
    );
  } finally {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`[release-db] FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
