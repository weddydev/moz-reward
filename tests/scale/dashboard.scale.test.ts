import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { londonDays } from "@/lib/dashboard/kpis";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { readDailyTotals } from "@/server/repos/dashboard";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { executionMs, explainAs, recordStatements, unkeyedScans } from "../support/explain";

/**
 * P2-01 acceptance: with a 50k-row ledger for the shop each Overview KPI query runs in < 50 ms, on an index scan,
 * never a sequential scan of the ledger. Opt-in, never in `test:int` (seconds of seeding): `pnpm test:scale`.
 *
 * The statements are the repo's own: `readDailyTotals` runs once with every statement recorded, and each is EXPLAINed
 * (ANALYZE, BUFFERS) under the role and RLS settings it ran with, so the plan is the one production gets (KI-358).
 * With sequential scans off, no plan may walk a whole index of the grown tables either. The target shop has 50k ledger rows over 180 days (earn plus some bonus and reversal rows) and
 * 4,000 members; nine other shops add another 50k rows, so the shop filter has real work to do.
 */
const TARGET_ROWS = Number(process.env.SCALE_LEDGER_ROWS ?? 50_000);
const OTHER_SHOPS = 9;
const MEMBERS = 4_000;
const DAYS = 180;
const LIMIT_MS = 50;

const rowsOf = (res: unknown): Record<string, unknown>[] =>
  Array.isArray(res)
    ? (res as Record<string, unknown>[])
    : ((res as { rows?: Record<string, unknown>[] }).rows ?? []);

/** The grown tables, and the index each KPI read must use: a cost inside one shop, so the shop alone isn't enough. */
const GROWN = ["ledger_entries", "memberships"] as const;
const READS = [
  {
    table: "ledger_entries",
    name: "ledger (visits + gold)",
    index: "ledger_entries_shop_created_idx",
  },
  { table: "memberships", name: "memberships (joins)", index: "memberships_shop_joined_idx" },
  { table: "offer_claims", name: "offer claims", index: null },
] as const;

describe("[P2-01] dashboard KPI queries on a 50k-row ledger", () => {
  it(
    `each KPI query < ${String(LIMIT_MS)} ms with an index scan, no seq scan on the ledger`,
    { timeout: 10 * 60_000 },
    async () => {
      const owner = await makeUser();
      const shops = await Promise.all(
        Array.from({ length: OTHER_SHOPS + 1 }, () => makeShop({ status: "active" })),
      );
      const target = shops[0];
      if (!target) throw new Error("no shop");
      await makeStaff(target.id, owner.id, "owner");
      const shopIds = shops.map((s) => s.id);

      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`SET LOCAL statement_timeout = 0`);
        await tx.execute(sql`
          CREATE TEMP TABLE scale_m ON COMMIT DROP AS
          SELECT gen_random_uuid() AS id, gen_random_uuid() AS uid, s.shop_id, g - 1 AS rn,
                 now() - (random() * ${DAYS}) * interval '1 day' AS joined_at
            FROM unnest(${`{${shopIds.join(",")}}`}::uuid[]) AS s(shop_id), generate_series(1, ${MEMBERS}) g`);
        await tx.execute(sql`
          INSERT INTO users (id, name, email, email_verified)
          SELECT uid, 'Scale member', 'scale-' || uid || '@test.moz.invalid', true FROM scale_m`);
        await tx.execute(sql`
          INSERT INTO memberships (id, user_id, shop_id, joined_at)
          SELECT id, uid, shop_id, joined_at FROM scale_m`);
        // TARGET_ROWS for the target shop, the same again spread over the others: 90% earn, the rest bonus or
        // reversal, at random instants over the last DAYS days.
        await tx.execute(sql`
          WITH r AS (
            SELECT g, CASE WHEN g <= ${TARGET_ROWS} THEN ${target.id}::uuid
                           ELSE (${`{${shopIds.slice(1).join(",")}}`}::uuid[])[1 + g % ${OTHER_SHOPS}] END AS shop_id
              FROM generate_series(1, ${TARGET_ROWS * 2}) g)
          INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, ref, created_at)
          SELECT gen_random_uuid(), m.id, r.shop_id,
                 (CASE WHEN r.g % 10 < 9 THEN 'earn' WHEN r.g % 20 = 9 THEN 'bonus_streak' ELSE 'reversal' END)::ledger_type,
                 CASE WHEN r.g % 10 < 9 THEN 100 WHEN r.g % 20 = 9 THEN 50 ELSE -100 END,
                 'scale:dash:' || r.g || ':' || gen_random_uuid(), '{}'::jsonb,
                 now() - (random() * ${DAYS}) * interval '1 day'
            FROM r JOIN scale_m m ON m.shop_id = r.shop_id AND m.rn = r.g % ${MEMBERS}`);
      });
      // Production tables have autovacuum's statistics; a fresh bulk load has none until ANALYZE.
      await db().execute(sql`ANALYZE ledger_entries`);
      await db().execute(sql`ANALYZE memberships`);
      const [count] = rowsOf(
        await db().execute(
          sql`SELECT count(*)::int AS n FROM ledger_entries WHERE shop_id = ${target.id}`,
        ),
      );
      expect(Number(count?.n)).toBeGreaterThanOrEqual(TARGET_ROWS);

      const scope = mintShopScope({ userId: owner.id, shopId: target.id, role: "owner" });
      const days = londonDays(new Date());
      const range = { from: days[0]?.start ?? new Date(), to: days.at(-1)?.end ?? new Date() };
      let totals: Awaited<ReturnType<typeof readDailyTotals>> = new Map();
      const sent = await recordStatements(async () => {
        totals = await readDailyTotals(scope, range);
      });
      expect(sent).toHaveLength(READS.length);
      expect([...totals.values()].some((t) => t.visits > 0)).toBe(true);

      const lines = [
        `[P2-01] ${String(TARGET_ROWS)} ledger rows for the shop (+${String(TARGET_ROWS)} in ${String(OTHER_SHOPS)} other shops), ${String(MEMBERS)} members each; window ${range.from.toISOString()} – ${range.to.toISOString()}`,
      ];
      for (const { table, name, index } of READS) {
        const stmt = sent.find((q) => q.query.includes(`from "${table}"`));
        if (!stmt) throw new Error(`no statement on ${table}`);
        // Warmed once (a fresh connection's first plan pays catalogue lookups), then the measured run.
        const plan = await explainAs(stmt, { analyze: 1 });
        const ms = executionMs(plan);
        lines.push(`--- ${name}: ${ms.toFixed(3)} ms ---`, plan);
        expect(ms, `${name} execution time`).toBeLessThan(LIMIT_MS);
        expect(unkeyedScans(await explainAs(stmt, { forceIndex: true }), GROWN), name).toEqual([]);
        if (index) {
          // Planned at 1M rows: at 4,000 members in one place on disk, reading them all by shop costs no more than the
          // date range does (0.3 ms), so only the grown plan says whether the read keeps to its range (KI-373).
          const grown = await explainAs(stmt, { grown: [table] });
          expect(grown, `${name} uses its index`).toContain(index);
          expect(plan, `${name}: no seq scan`).not.toMatch(new RegExp(`Seq Scan on ${table}`));
        }
      }
      const report = lines.join("\n");
      // Vitest hides a passing test's console: the evidence goes to .artifacts/ as well.
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p2-01-dashboard-explain.txt", report);
      process.stderr.write(`${report}\n`);
    },
  );
});
