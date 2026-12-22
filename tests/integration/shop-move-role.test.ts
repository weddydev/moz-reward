import { readFileSync } from "node:fs";
import path from "node:path";
import { getTableName, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { databaseRoleFacts, databaseRoleProblem } from "@/server/boot";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { INSERT_ORDER, updateRights } from "@/server/shop-move/plan";
import {
  DROP_ROLE_SQL,
  IMPORT_ROLE,
  ownDatabase,
  ROLE_SQL,
  roleExists,
  runAsSuperuser,
  withImportRole,
  withRoleLock,
} from "../support/shop-move";

/**
 * fu-B-p601tool step D (docs/plans/fu-B-p601tool.md §2 [1][3]): moz_shop_import has exactly the rights the plan names,
 * the worker holds nothing until it asks, and the role never outlives one command.
 */
const infra = (file: string): string =>
  readFileSync(path.join(import.meta.dirname, "..", "..", "infra", file), "utf8");
const worker = () => dbAs("system");

/** The SQLSTATE a statement ends with when moz_worker runs it as the import role; null when it is allowed. */
async function asImporter(statement: string): Promise<string | null> {
  const undo = new Error("undo");
  try {
    await worker().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE moz_shop_import`);
      await tx.execute(statement);
      throw undo;
    });
  } catch (e) {
    if (e === undo) return null;
    const cause = (e as { cause?: { code?: string } }).cause;
    return cause?.code ?? "unknown";
  }
  return null;
}

beforeAll(async () => {
  await db().execute(sql`SELECT 1`);
});

describe("[P6-01] moz_shop_import: exactly the plan's rights", () => {
  it("can't log in or be a superuser, and the worker inherits nothing and can't pass it on", async () => {
    await withImportRole(ownDatabase(), async () => {
      const [role] = await db().execute(sql`
        SELECT rolcanlogin, rolsuper, rolbypassrls, rolinherit, rolcreaterole, rolcreatedb, rolreplication
        FROM pg_roles WHERE rolname = ${IMPORT_ROLE}`);
      expect(role).toEqual({
        rolcanlogin: false,
        rolsuper: false,
        rolbypassrls: true,
        rolinherit: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
      });
      const members = await db().execute(sql`
        SELECT member::regrole::text AS who, admin_option, inherit_option, set_option
        FROM pg_auth_members WHERE roleid = ${IMPORT_ROLE}::regrole AND member <> 'moz'::regrole`);
      expect([...members]).toEqual([
        { who: "moz_worker", admin_option: false, inherit_option: false, set_option: true },
      ]);
      const memberOf = await db().execute(
        sql`SELECT 1 FROM pg_auth_members WHERE member = ${IMPORT_ROLE}::regrole`,
      );
      expect(memberOf).toHaveLength(0);
      // The importer's own container still passes the boot check while the role is there.
      expect(
        databaseRoleProblem(await databaseRoleFacts(worker().$client), true, "moz_worker"),
      ).toBeNull();
    });
  });

  it("table and column grants are the plan's: SELECT and INSERT where it writes, UPDATE on its columns, nothing else", async () => {
    await withImportRole(ownDatabase(), async () => {
      const tables = await db().execute<{ name: string; rights: string }>(sql`
        SELECT c.relname AS name, string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) AS rights
        FROM pg_class c, aclexplode(c.relacl) a WHERE a.grantee = ${IMPORT_ROLE}::regrole GROUP BY 1 ORDER BY 1`);
      expect([...tables]).toEqual(
        INSERT_ORDER.map((t) => ({ name: getTableName(schema[t]), rights: "INSERT,SELECT" })).sort(
          (a, b) => (a.name < b.name ? -1 : 1),
        ),
      );
      const columns = await db().execute<{ name: string; column: string; rights: string }>(sql`
        SELECT c.relname AS name, t.attname AS column, a.privilege_type AS rights
        FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid, aclexplode(t.attacl) a
        WHERE a.grantee = ${IMPORT_ROLE}::regrole ORDER BY 1, 2`);
      const updates: Record<string, string[]> = {};
      for (const c of columns) {
        expect(c.rights).toBe("UPDATE");
        updates[c.name] = [...(updates[c.name] ?? []), c.column];
      }
      expect(updates).toEqual(updateRights());
      expect(updateRights()).toEqual({
        rewards: ["expires_at"],
        shop_receipt_counters: ["last_number"],
        shops: ["cover_upload_id", "cover_url", "logo_upload_id", "logo_url"],
      });
      const rest = await db().execute(sql`
        SELECT 'function' AS kind FROM pg_proc p, aclexplode(p.proacl) a WHERE a.grantee = ${IMPORT_ROLE}::regrole
        UNION ALL SELECT 'parameter ' || p.parname || ' ' || a.privilege_type
          FROM pg_parameter_acl p, aclexplode(p.paracl) a WHERE a.grantee = ${IMPORT_ROLE}::regrole
        UNION ALL SELECT 'schema ' || n.nspname || ' ' || a.privilege_type
          FROM pg_namespace n, aclexplode(n.nspacl) a WHERE a.grantee = ${IMPORT_ROLE}::regrole ORDER BY 1`);
      expect(rest.map((r) => r["kind"])).toEqual([
        "parameter log_error_verbosity SET",
        "schema public USAGE",
      ]);
    });
  });

  it("whatever it wasn't given is refused by the database", async () => {
    await withImportRole(ownDatabase(), async () => {
      const refused = [
        "UPDATE shops SET status = 'closed'",
        "UPDATE shops SET name = 'x'",
        "UPDATE rewards SET redeemed_at = now()",
        "UPDATE shop_receipt_counters SET shop_id = shop_id",
        "UPDATE users SET email = 'x'",
        "UPDATE shop_staff SET active = true",
        "UPDATE memberships SET progress_gold = 1",
        "UPDATE ledger_entries SET points = 1",
        "UPDATE staff_invites SET token_hash = 'x'",
        "DELETE FROM sessions",
        "DELETE FROM users",
        "DELETE FROM ledger_entries",
        "DELETE FROM audit_logs",
        "TRUNCATE age_refusals",
        "SELECT secret FROM two_factors",
        "SELECT * FROM accounts",
        "SELECT * FROM sessions",
        "INSERT INTO sessions DEFAULT VALUES",
        "INSERT INTO admin_members DEFAULT VALUES",
        "INSERT INTO payments DEFAULT VALUES",
        "INSERT INTO outbox DEFAULT VALUES",
        "ALTER TABLE rewards DISABLE TRIGGER USER",
        "CREATE TABLE import_probe (id int)",
        "SET LOCAL session_replication_role = replica",
        "SET LOCAL log_statement = 'none'",
        "SET LOCAL log_min_messages = 'fatal'",
        "ALTER ROLE moz_worker SUPERUSER",
      ];
      const got: Record<string, string | null> = {};
      for (const s of refused) got[s] = await asImporter(s);
      expect(Object.entries(got).filter(([, code]) => code !== "42501")).toEqual([]);
      // And what it was given works, so the refusals above aren't a role that can do nothing.
      for (const s of [
        "UPDATE rewards SET expires_at = expires_at",
        "UPDATE shops SET logo_url = logo_url, cover_url = cover_url, logo_upload_id = NULL, cover_upload_id = NULL",
        "UPDATE shop_receipt_counters SET last_number = last_number + 1",
        "SET LOCAL log_error_verbosity = terse",
        "SELECT count(*) FROM audit_logs",
      ])
        expect(await asImporter(s), s).toBeNull();
    });
  });

  it("the web role can't become it, and the worker alone, without SET ROLE, still can't write what it couldn't", async () => {
    await withImportRole(ownDatabase(), async () => {
      const code = (run: Promise<unknown>) =>
        run.then(
          () => null,
          (e: unknown) => (e as { cause?: { code?: string } }).cause?.code,
        );
      for (const role of ["app", "auth"] as const)
        expect(await code(dbAs(role).execute(sql`SET ROLE moz_shop_import`))).toBe("42501");
      expect(await code(worker().execute(sql`UPDATE rewards SET expires_at = expires_at`))).toBe(
        "42501",
      );
      expect(await code(worker().execute(sql`SET log_error_verbosity = terse`))).toBe("42501");
    });
  });
});

describe("[P6-01] moz_shop_import: it never outlives one command [1]", () => {
  it("isn't there before or after; creating it over a leftover is refused", async () => {
    await withRoleLock(async () => {
      expect(await roleExists()).toBe(false);
      await runAsSuperuser(ownDatabase(), ROLE_SQL);
      expect(await roleExists()).toBe(true);
      await expect(runAsSuperuser(ownDatabase(), ROLE_SQL)).rejects.toThrow(/already exists/);
      await runAsSuperuser(ownDatabase(), DROP_ROLE_SQL);
      expect(await roleExists()).toBe(false);
      await runAsSuperuser(ownDatabase(), DROP_ROLE_SQL);
      expect(await asImporter("SELECT 1")).not.toBeNull();
      const [left] = await db().execute<{ n: number }>(sql`
        SELECT (SELECT count(*) FROM pg_class c, aclexplode(c.relacl) a WHERE a.grantee NOT IN
          (SELECT oid FROM pg_roles) AND a.grantee <> 0)::int AS n`);
      expect(left?.n).toBe(0);
    });
  });

  it("a leftover from a killed run is removed while its last transaction is still open, which then can't commit more", async () => {
    await withRoleLock(async () => {
      await runAsSuperuser(ownDatabase(), ROLE_SQL);
      let after: unknown;
      await worker()
        .transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE moz_shop_import`);
          await tx.execute(sql`SELECT count(*) FROM users`);
          await runAsSuperuser(ownDatabase(), DROP_ROLE_SQL);
          await tx.execute(sql`INSERT INTO users (id, name, email)
            VALUES ('01900000-0000-7000-8000-0000000000ee', 'Late', 'late@people.invalid')`);
        })
        .catch((e: unknown) => {
          after = e;
        });
      expect(after).toBeInstanceOf(Error);
      expect(await roleExists()).toBe(false);
      const [late] = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM users WHERE email = 'late@people.invalid'`,
      );
      expect(late?.n).toBe(0);
    });
  });

  it("bootstrap.sql removes a leftover with the same block, and the backup check names one", async () => {
    const block = DROP_ROLE_SQL.slice(DROP_ROLE_SQL.indexOf("DO $drop_import_role$"));
    const bootstrap = infra("postgres/bootstrap.sql");
    expect(bootstrap).toContain(block);
    // Grants live in the app database, so the block has to run there.
    expect(bootstrap.indexOf(block)).toBeGreaterThan(bootstrap.indexOf("\\connect moz"));

    const checks = infra("backup/checks.sql");
    const helper = /CREATE FUNCTION pg_temp\.backup_check[\s\S]*?\$\$;/.exec(checks)?.[0] ?? "";
    const check =
      /SELECT pg_temp\.backup_check\('shop-import-role'[\s\S]*?;/.exec(checks)?.[0] ?? "";
    expect(check).not.toBe("");
    await withRoleLock(async () => {
      await runAsSuperuser(ownDatabase(), helper + check);
      await runAsSuperuser(ownDatabase(), ROLE_SQL);
      await expect(runAsSuperuser(ownDatabase(), helper + check)).rejects.toThrow(
        /backup check failed: shop-import-role/,
      );
      await runAsSuperuser(ownDatabase(), block);
      expect(await roleExists()).toBe(false);
    });
  });
});
