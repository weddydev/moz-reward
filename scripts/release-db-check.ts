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
  "second release: migrate and bootstrap again",
  "owner inheritance window probe",
  "RLS sweep as the real moz_owner",
  "an inheriting owner membership fails the sweep",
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
 * so migrations can hand objects over). Inheriting their rights, it would read ~75 RLS tables through their own
 * `USING (true)` policies (P5-07 step B finding, plan §10). The fix is the release's own state, not this check:
 * bootstrap.sql's last step sets every owner membership `INHERIT FALSE`, and migrate.ts turns inheritance on only for
 * the length of a run (`withOwnerInheritance`). So the sweep first refuses any inheriting membership, then reads as
 * the owner exactly as a release leaves it; no superuser step changes the roles before it.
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
  -- P5-07 step B finding: at rest the owner inherits no role (bootstrap.sql step 6, migrate.ts window).
  IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = 'moz_owner'::regrole AND m.inherit_option) THEN
    RAISE EXCEPTION 'moz_owner inherits roles at rest: %',
      (SELECT string_agg(m.roleid::regrole::text || ' (granted by ' || m.grantor::regrole::text || ')', ', ')
         FROM pg_auth_members m WHERE m.member = 'moz_owner'::regrole AND m.inherit_option);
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

/**
 * Step 10 (design check test d): one owner membership granted back with inheritance, as the superuser. The sweep must
 * then fail; bootstrap.sql run again takes it back (its last step), and the sweep passes again.
 */
export const OWNER_INHERIT_GRANT_BACK_SQL = String.raw`GRANT moz_rls TO moz_owner WITH INHERIT TRUE;
`;

/**
 * Step 8 (design check tests b, c), as moz_owner on the released database: inside migrate.ts's window the owner may
 * `CREATE OR REPLACE` a function a definer-owner role owns (here a real moz_rls function, replaced by its own
 * definition, so nothing changes); outside it the same statement is refused ("must be owner"), which shows the window
 * is what makes it work; a run that fails inside the window still leaves no inheriting membership.
 */
export async function ownerWindowProbe(url: string): Promise<void> {
  const { migrationClient, withOwnerInheritance } = await import("../src/server/db/migrate");
  const client = migrationClient(url);
  const inheriting = async (): Promise<number> => {
    const [r] = await client<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_auth_members WHERE member = 'moz_owner'::regrole AND inherit_option`;
    return r?.n ?? -1;
  };
  try {
    const [me] = await client<{ u: string }[]>`SELECT current_user AS u`;
    if (me?.u !== "moz_owner") throw new Error(`probe must run as moz_owner, not ${String(me?.u)}`);
    if ((await inheriting()) !== 0) throw new Error("moz_owner inherits roles before the probe");
    const [fn] = await client<{ def: string; name: string }[]>`
      SELECT pg_get_functiondef(p.oid) AS def, p.oid::regprocedure::text AS name
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prokind = 'f' AND pg_get_userbyid(p.proowner) = 'moz_rls'
       ORDER BY p.oid LIMIT 1`;
    if (!fn) throw new Error("no moz_rls-owned function to probe");
    await withOwnerInheritance(client, () => client.unsafe(fn.def));
    if ((await inheriting()) !== 0) throw new Error("the window left an inheriting membership");
    let refused = "";
    try {
      await client.unsafe(fn.def);
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
    if (!/must be owner/.test(refused))
      throw new Error(
        `outside the window the owner replaced ${fn.name} (${refused || "no error"})`,
      );
    const failure = new Error("probe: a migration failed");
    const caught = await withOwnerInheritance(client, () => Promise.reject(failure)).catch(
      (e: unknown) => e,
    );
    if (caught !== failure) throw new Error("the window swallowed a failed run");
    if ((await inheriting()) !== 0) throw new Error("a failed run left an inheriting membership");
    console.warn(`[release-db] owner window probe: ${fn.name} replaced inside, refused outside`);
  } finally {
    await client.end();
  }
}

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

export function run(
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

export function waitReady(name: string): void {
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
    const migrateAsOwner = (): void => {
      run("pnpm", ["-s", "exec", "tsx", "src/server/db/migrate.ts", "--url-stdin"], {
        input: `${ownerUrl(pw.owner, port)}\n`,
        stdio: ["pipe", "inherit", "pipe"],
      });
    };
    // A real password login as moz_owner over TCP (the password travels in the child's environment, never argv).
    const ownerSweep = (): void => {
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
    };
    step(2);
    migrateAsOwner();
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
    // The next release on the same database: no migration left to apply, bootstrap's last step runs again.
    step(7);
    migrateAsOwner();
    psql(bootstrapHeader(pw) + bootstrap);
    step(8);
    run("pnpm", ["-s", "exec", "tsx", "scripts/release-db-check.ts", "--owner-window-probe"], {
      input: `${ownerUrl(pw.owner, port)}\n`,
      stdio: ["pipe", "inherit", "pipe"],
    });
    step(9);
    psql(OWNER_SWEEP_SEEDED_SQL);
    ownerSweep();
    step(10);
    psql(`\\c moz\n${OWNER_INHERIT_GRANT_BACK_SQL}`);
    let sweptAnyway = true;
    try {
      ownerSweep();
    } catch (e) {
      sweptAnyway = !/moz_owner inherits roles at rest/.test(e instanceof Error ? e.message : "");
    }
    if (sweptAnyway)
      throw new Error(
        "the sweep passed (or failed for another reason) with an inheriting membership",
      );
    psql(bootstrapHeader(pw) + bootstrap);
    ownerSweep();
    console.warn(
      "[release-db] PASS: bootstrap, migrations as moz_owner, the seed as moz_worker, the audit partition guards, a second release with the owner inheritance window, and the RLS sweep as moz_owner (no inheriting membership) all succeeded",
    );
  } finally {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  }
}

async function probeFromStdin(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  await ownerWindowProbe(Buffer.concat(chunks).toString("utf8").trim());
}

if (isDirectRun(import.meta.url) && process.argv.includes("--owner-window-probe")) {
  probeFromStdin().catch((e: unknown) => {
    console.error(
      `[release-db] owner window probe FAIL: ${e instanceof Error ? e.message : String(e)}`,
    );
    process.exit(1);
  });
} else if (isDirectRun(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`[release-db] FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
