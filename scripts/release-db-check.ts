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
    console.warn(
      "[release-db] PASS: bootstrap, migrations as moz_owner, the seed as moz_worker and the audit partition guards all succeeded",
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
