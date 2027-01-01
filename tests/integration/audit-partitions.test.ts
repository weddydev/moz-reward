import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AuditAction } from "@/lib/audit-catalog";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { withScope } from "@/server/repos/_base";
import { ensureAuditPartitions, partitionMonthsAhead } from "@/server/repos/partitions";
import { auditAs } from "@/server/services/audit";

/**
 * P2-13 step F2 (plan §7 [1], §9): `audit_logs` is partitioned by month (drizzle/0077). Rows are kept, every
 * partition is append-only (the row trigger is cloned, the TRUNCATE trigger is added per partition), the app roles
 * can't reach a partition directly, and the partitions-ensure job keeps months ahead with an alert below 2.
 * The 2-year drop is tested with the other retention rules (retention.test.ts).
 */
const SCOPE = systemScope("test: audit partitions");
const DENIED = "42501";
const APPEND_ONLY = "23001"; // restrict_violation, raised by reject_mutation()

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

/** This month's partition (the one a row written now lands in). */
async function currentPartition(): Promise<string> {
  const [row] = await db().execute<{ name: string }>(
    sql`SELECT 'audit_logs_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMM') AS name`,
  );
  if (!row) throw new Error("no partition name");
  return row.name;
}

describe("[P2-13] audit_logs partitioned by month (step F2)", () => {
  it("is a range-partitioned table owned by moz_partitions with (id, at) as its key and no DEFAULT partition", async () => {
    const [t] = await db().execute<{
      kind: string;
      owner: string;
      key: string;
      strategy: string;
    }>(sql`
      SELECT c.relkind::text AS kind, pg_get_userbyid(c.relowner) AS owner,
             pg_get_constraintdef(k.oid) AS key, pg_get_partkeydef(c.oid) AS strategy
        FROM pg_class c JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'p'
       WHERE c.oid = 'public.audit_logs'::regclass`);
    expect(t).toEqual({
      kind: "p",
      owner: "moz_partitions",
      key: "PRIMARY KEY (id, at)",
      strategy: "RANGE (at)",
    });
    const parts = await db().execute<{ name: string; bound: string; owner: string }>(sql`
      SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bound, pg_get_userbyid(c.relowner) AS owner
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.audit_logs'::regclass`);
    expect([...parts].length).toBeGreaterThanOrEqual(4);
    for (const p of parts) {
      expect(p.bound, p.name).not.toBe("DEFAULT");
      expect(p.owner, p.name).toBe("moz_partitions");
    }
  });

  it("keeps rows written through the parent, by every writing role, readable through the parent", async () => {
    const marker = `test.partition_${newId().slice(-8)}` as AuditAction;
    await auditAs(SCOPE, { action: marker, entity: "test", meta: { n: 1 } });
    const [row] = await db().execute<{ at: Date; part: string }>(sql`
      SELECT at, tableoid::regclass::text AS part FROM audit_logs WHERE action = ${marker}`);
    expect(row?.part).toBe(await currentPartition());
    // The worker reads through the parent, as before the conversion.
    const seen = await withScope(SCOPE, (q) =>
      q.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = ${marker}`,
      ),
    );
    expect([...seen][0]?.n).toBe(1);
  });

  it("KI-402: takes a row from last month, whatever day the test database was made", async () => {
    const id = newId();
    await db().execute(sql`
      INSERT INTO audit_logs (id, actor_role, action, entity, at) VALUES (${id}::uuid, 'system', 'test.last_month',
        'test', (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 second')`);
    const [row] = await db().execute<{ part: string; expected: string }>(sql`
      SELECT tableoid::regclass::text AS part,
             'audit_logs_' || to_char((now() AT TIME ZONE 'UTC') - interval '1 month', 'YYYYMM') AS expected
        FROM audit_logs WHERE id = ${id}::uuid`);
    expect(row?.part).toBe(row?.expected);
  });

  it("is append-only on a child partition too: UPDATE, DELETE and TRUNCATE are refused", async () => {
    const id = newId();
    await db().execute(sql`
      INSERT INTO audit_logs (id, actor_role, action, entity) VALUES (${id}::uuid, 'system', 'test.child_guard', 'test')`);
    const child = sql.identifier(await currentPartition());
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE ${child} SET action = 'tampered' WHERE id = ${id}::uuid`),
      ),
    ).toBe(APPEND_ONLY);
    expect(await pgCode(() => db().execute(sql`DELETE FROM ${child} WHERE id = ${id}::uuid`))).toBe(
      APPEND_ONLY,
    );
    expect(await pgCode(() => db().execute(sql`TRUNCATE ${child}`))).toBe(APPEND_ONLY);
    expect(await pgCode(() => db().execute(sql`TRUNCATE audit_logs`))).toBe(APPEND_ONLY);
    const [left] = await db().execute<{ action: string }>(
      sql`SELECT action FROM audit_logs WHERE id = ${id}::uuid`,
    );
    expect(left?.action).toBe("test.child_guard");
  });

  it("gives the app, auth and worker roles no access to a partition, and no UPDATE/DELETE/TRUNCATE on the parent", async () => {
    const child = sql.identifier(await currentPartition());
    // The web and auth pools, and the worker (BYPASSRLS) through its system scope.
    const as = {
      app: (q: ReturnType<typeof sql>) => dbAs("app").execute(q),
      auth: (q: ReturnType<typeof sql>) => dbAs("auth").execute(q),
      worker: (q: ReturnType<typeof sql>) => withScope(SCOPE, (t) => t.execute(q)),
    };
    for (const [role, run] of Object.entries(as)) {
      expect(await pgCode(() => run(sql`SELECT 1 FROM ${child} LIMIT 1`)), role).toBe(DENIED);
      expect(
        await pgCode(() =>
          run(sql`
            INSERT INTO ${child} (id, actor_role, action, entity) VALUES (${newId()}::uuid, 'system', 'test.direct', 'test')`),
        ),
        role,
      ).toBe(DENIED);
    }
    const [grants] = await db().execute<Record<string, boolean>>(sql`
      SELECT bool_or(has_table_privilege(r, 'public.audit_logs', p)) AS any_write
        FROM unnest(ARRAY['moz_app', 'moz_auth', 'moz_worker']) r, unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) p`);
    expect(grants?.any_write).toBe(false);
    // Every partition: RLS enabled and forced, no grant to anyone but its owner.
    const parts = await db().execute<{
      name: string;
      rls: boolean;
      forced: boolean;
      acl: string | null;
    }>(sql`
      SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, c.relacl::text AS acl
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.audit_logs'::regclass`);
    for (const p of parts) {
      expect(p.rls && p.forced, p.name).toBe(true);
      expect(p.acl ?? "", p.name).not.toMatch(/moz_app|moz_auth|moz_worker|(^|[{,])=/);
    }
  });

  it("creates partitions ahead through the worker-only definer, bounded, and alerts below 2 months ahead", async () => {
    expect(await pgCode(() => dbAs("app").execute(sql`SELECT ensure_audit_partitions(3)`))).toBe(
      DENIED,
    );
    expect(await pgCode(() => dbAs("auth").execute(sql`SELECT ensure_audit_partitions(3)`))).toBe(
      DENIED,
    );
    await expect(ensureAuditPartitions(SCOPE, 0)).rejects.toThrow();
    await expect(ensureAuditPartitions(SCOPE, 13)).rejects.toThrow();
    await ensureAuditPartitions(SCOPE, 3);
    expect(await partitionMonthsAhead(SCOPE, "audit_logs")).toBe(3);

    // Lose the two furthest months (empty, in the future): the monitor sees 1 ahead and alerts.
    const far = await db().execute<{ name: string }>(sql`
      SELECT 'audit_logs_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYYMM') AS name
        FROM generate_series(2, 3) i`);
    for (const { name } of far) await db().execute(sql`DROP TABLE ${sql.identifier(name)}`);
    // What the health monitor reads; below 2 it raises `health.partitions` (health-rules.test.ts).
    expect(await partitionMonthsAhead(SCOPE, "audit_logs")).toBe(1);

    // The daily job's call puts them back, hardened like the rest.
    expect(await ensureAuditPartitions(SCOPE, 3)).toBe(2);
    expect(await ensureAuditPartitions(SCOPE, 3)).toBe(0);
    expect(await partitionMonthsAhead(SCOPE, "audit_logs")).toBe(3);
    for (const { name } of far) {
      const [p] = await db().execute<{
        forced: boolean;
        acl: string | null;
        truncate_guard: boolean;
      }>(sql`
        SELECT c.relforcerowsecurity AS forced, c.relacl::text AS acl,
               EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'audit_logs_no_truncate') AS truncate_guard
          FROM pg_class c WHERE c.relname = ${name}`);
      expect(p, name).toEqual({
        forced: true,
        acl: "{moz_partitions=arwdDxtm/moz_partitions}",
        truncate_guard: true,
      });
    }
  });
});
