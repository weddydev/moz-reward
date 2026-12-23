import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { transaction } from "@/server/repos/_base";
import { readOverviewAggregates } from "@/server/repos/admin-overview";
import { readAuditLogPage } from "@/server/services/audit-log";
import { makeUser } from "@/server/testing/factories";
import { makeAdmin } from "../fixtures/factories";
import { explainAs, recordStatements, unkeyedScans } from "../support/explain";

/**
 * P2-15 plan §6, §11 (scale): on the P2-16 seed's size (200 shops, 50,000 members, a 50k-row ledger over 180 days,
 * pending applications, plans, open data requests) `admin_overview()` answers in ≤ 150 ms as the web role under an
 * admin's RLS settings, and the Audit log's unfiltered first page over 50,000 audit rows does too (same budget,
 * DECISIONS "P2-15 step E"). Opt-in, never in `test:int` (seconds of seeding): `pnpm test:scale`.
 * The definer's own ledger reads (their text from pg_proc) are EXPLAINed as its owner `moz_admin_overview` and the audit
 * page as the web role, each behind its real policies (KI-358).
 * Each read is warmed once (a fresh connection's first plan pays catalogue lookups), then the median of 5 counts.
 */
const SHOPS = 200;
const MEMBERS = 50_000;
const LEDGER_ROWS = Number(process.env.SCALE_LEDGER_ROWS ?? 50_000);
const AUDIT_ROWS = 50_000;
const DAYS = 180;
const LIMIT_MS = 150;
const RUNS = 5;

/** The `n`th 6-character code in the shop-code / member-ID alphabet (`^[2-9A-HJKMNP-TV-Z]{6}$`), as SQL. */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const codeOf = (n: string) =>
  sql.raw(`(SELECT string_agg(substr('${CODE_ALPHABET}', 1 + ((${n}) / (30::bigint ^ k)::bigint % 30)::int, 1), '' ORDER BY k)
     FROM generate_series(0, 5) k)`);

const rowsOf = (res: unknown): Record<string, unknown>[] =>
  Array.isArray(res)
    ? (res as Record<string, unknown>[])
    : ((res as { rows?: Record<string, unknown>[] }).rows ?? []);

async function medianMs(run: () => Promise<unknown>): Promise<number> {
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    await run();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(RUNS / 2)] ?? Number.NaN;
}

describe("[P2-15] admin Overview and Audit log first page at the P2-16 seed size", () => {
  it(
    `admin_overview() and the audit first page each ≤ ${String(LIMIT_MS)} ms`,
    { timeout: 10 * 60_000 },
    async () => {
      const user = await makeUser();
      await makeAdmin(user.id, "owner");
      const owner = mintAdminScope({ userId: user.id, role: "owner" });

      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`SET LOCAL statement_timeout = 0`);
        // Shops in every state, postcodes over 30 areas; each live shop has a monthly plan ending within 60 days.
        await tx.execute(sql`
          CREATE TEMP TABLE scale_s ON COMMIT DROP AS
          SELECT gen_random_uuid() AS id, g,
                 (ARRAY['active','active','active','active','expiring','grace','restricted','suspended','closed',
                        'pending'])[1 + g % 10]::shop_status AS status
            FROM generate_series(1, ${SHOPS}) g`);
        await tx.execute(sql`
          INSERT INTO shops (id, slug, shop_code, name, category, status, postcode)
          SELECT id, 'scale-ov-' || id, ${codeOf("700000000 + g")}, 'Scale shop', 'cafe', status,
                 chr(65 + g % 26) || chr(65 + (g / 26) % 3) || (1 + g % 9) || ' 1AA'
            FROM scale_s
          ON CONFLICT DO NOTHING`);
        await tx.execute(sql`
          INSERT INTO plans (shop_id, type, starts_on, expires_on, expiry_set_on)
          SELECT id, 'monthly', current_date - 30, current_date + (g % 60), current_date - 30
            FROM scale_s WHERE status NOT IN ('pending', 'closed') AND id IN (SELECT id FROM shops)`);
        // Members: customer accounts (a few erased).
        await tx.execute(sql`
          CREATE TEMP TABLE scale_u ON COMMIT DROP AS
          SELECT gen_random_uuid() AS id, g FROM generate_series(1, ${MEMBERS}) g`);
        await tx.execute(sql`
          INSERT INTO users (id, name, email, email_verified, erased_at)
          SELECT id, 'Scale member', 'scale-ov-' || id || '@test.moz.invalid', true,
                 CASE WHEN g % 100 = 0 THEN now() END
            FROM scale_u`);
        await tx.execute(sql`
          INSERT INTO customer_profiles (user_id, full_name, member_id)
          SELECT id, 'Scale member', ${codeOf("600000000 + g")} FROM scale_u
          ON CONFLICT DO NOTHING`);
        // The ledger: 90% earn, the rest bonus or reversal, over the last DAYS days, across the live shops.
        await tx.execute(sql`
          WITH live AS (SELECT array_agg(id) AS ids FROM scale_s WHERE status NOT IN ('pending', 'closed'))
          INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, ref, created_at)
          SELECT gen_random_uuid(), gen_random_uuid(), live.ids[1 + g % array_length(live.ids, 1)],
                 (CASE WHEN g % 10 < 9 THEN 'earn' WHEN g % 20 = 9 THEN 'bonus_streak' ELSE 'reversal' END)::ledger_type,
                 CASE WHEN g % 10 < 9 THEN 100 WHEN g % 20 = 9 THEN 50 ELSE -100 END,
                 'scale:ov:' || g || ':' || gen_random_uuid(), '{}'::jsonb,
                 now() - (random() * ${DAYS}) * interval '1 day'
            FROM live, generate_series(1, ${LEDGER_ROWS}) g`);
        // Waiting work for the alerts: applications, data requests, failed jobs, integrity issues.
        await tx.execute(sql`
          INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at)
          SELECT gen_random_uuid(), 'scale-ov-app-' || g || '@test.moz.invalid', 'Scale café', 'monthly', '{}'::jsonb,
                 gen_random_uuid(), now() - g * interval '1 hour'
            FROM generate_series(1, 300) g`);
        await tx.execute(sql`
          INSERT INTO data_requests (id, user_id, kind, source, requested_by, due_at)
          SELECT gen_random_uuid(), id, 'export', 'admin', ${user.id}, now() + (g % 40 - 5) * interval '1 day'
            FROM scale_u WHERE g <= 500`);
        await tx.execute(sql`
          INSERT INTO failed_jobs (id, queue, job_name, job_id, payload, error, attempts)
          SELECT gen_random_uuid(), 'email', 'scale', gen_random_uuid()::text, '{}'::jsonb, 'Error: x', 3
            FROM generate_series(1, 200)`);
        // The audit log: 50k rows this month (partitions exist from the current month on, KI-314).
        await tx.execute(sql`
          INSERT INTO audit_logs (id, actor_id, actor_role, action, entity, entity_id, meta, at)
          SELECT gen_random_uuid(), ${user.id}, 'admin_owner', 'admin.read', 'shop', gen_random_uuid(), '{}'::jsonb,
                 date_trunc('month', now()) + random() * (now() - date_trunc('month', now()))
            FROM generate_series(1, ${AUDIT_ROWS})`);
      });
      for (const t of [
        "shops",
        "users",
        "customer_profiles",
        "ledger_entries",
        "applications",
        "plans",
        "data_requests",
        "failed_jobs",
        "audit_logs",
      ]) {
        await db().execute(sql.raw(`ANALYZE ${t}`));
      }

      const overview = await transaction(owner, (tx) => readOverviewAggregates(owner, tx));
      expect(overview.kpis.members).toBeGreaterThanOrEqual(MEMBERS * 0.99);
      expect(overview.kpis.shopsActive).toBeGreaterThanOrEqual(SHOPS * 0.6);
      expect(overview.activity.reduce((n, d) => n + d.visits, 0)).toBeGreaterThan(0);
      const overviewMs = await medianMs(() =>
        transaction(owner, (tx) => readOverviewAggregates(owner, tx)),
      );

      const page = await readAuditLogPage(owner, {});
      expect(page.rows.length).toBeGreaterThan(0);
      const auditMs = await medianMs(() => readAuditLogPage(owner, {}));

      // The definer's two ledger reads (7-day totals, 30-day activity): a range on the ledger's created_at index,
      // never the whole ledger.
      const [call] = await recordStatements(() =>
        transaction(owner, (tx) => readOverviewAggregates(owner, tx)),
      );
      if (!call) throw new Error("admin_overview() was not recorded");
      const [fn] = rowsOf(
        await db().execute(
          sql`SELECT prosrc FROM pg_proc WHERE oid = 'public.admin_overview()'::regprocedure`,
        ),
      );
      const src = String(fn?.["prosrc"]);
      const since = (days: number) =>
        `'${new Date(Date.now() - days * 86_400_000).toISOString()}'::timestamptz`;
      const week = /FROM public\.ledger_entries l WHERE l\.created_at >= week_from/.exec(src)?.[0];
      const month =
        /SELECT \(l\.created_at AT TIME ZONE 'Europe\/London'\)::date AS day, count\(\*\) AS n\s+FROM public\.ledger_entries l\s[\s\S]*?GROUP BY 1/.exec(
          src,
        )?.[0];
      if (!week || !month) throw new Error("admin_overview(): its ledger reads were not found");
      const activity = {
        "7-day totals": `SELECT count(*) FILTER (WHERE l.type = 'earn'), sum(l.points) ${week.replace("week_from", since(7))}`,
        "30-day activity": month.replace("month_from", since(30)),
      };
      const plans: string[] = [];
      for (const [name, query] of Object.entries(activity)) {
        const stmt = { ...call, query, params: [] };
        const plan = await explainAs(stmt, { as: "moz_admin_overview", analyze: 1 });
        const forced = await explainAs(stmt, { as: "moz_admin_overview", forceIndex: true });
        plans.push(`--- ${name} plan ---`, plan);
        expect(plan, `${name}: index range on created_at`).toMatch(/ledger_entries_created_idx/);
        expect(unkeyedScans(forced, ["ledger_entries"]), name).toEqual([]);
      }

      // The audit page reads the newest rows off the (at, id) index and stops at its limit: no scan, no sort.
      const auditRead = (await recordStatements(() => readAuditLogPage(owner, {}))).find((q) =>
        /FROM public\.audit_logs l/.test(q.query),
      );
      if (!auditRead) throw new Error("the audit page's read was not recorded");
      const auditPlan = await explainAs(auditRead, { analyze: 1 });
      plans.push("--- audit first page plan ---", auditPlan);
      expect(auditPlan, "audit page: index order").toMatch(/Index (Only )?Scan/);
      expect(auditPlan, "audit page: no sort").not.toMatch(/\bSort {2}\(cost/);

      const report = [
        `[P2-15] ${String(SHOPS)} shops, ${String(MEMBERS)} members, ${String(LEDGER_ROWS)} ledger rows over ${String(DAYS)} days, ${String(AUDIT_ROWS)} audit rows`,
        `admin_overview(): median of ${String(RUNS)} = ${overviewMs.toFixed(1)} ms (limit ${String(LIMIT_MS)})`,
        `audit log first page: median of ${String(RUNS)} = ${auditMs.toFixed(1)} ms (limit ${String(LIMIT_MS)})`,
        ...plans,
      ].join("\n");
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p2-15-overview-scale.txt", report);
      process.stderr.write(`${report}\n`);
      expect(overviewMs, "admin_overview()").toBeLessThanOrEqual(LIMIT_MS);
      expect(auditMs, "audit first page").toBeLessThanOrEqual(LIMIT_MS);
    },
  );
});
