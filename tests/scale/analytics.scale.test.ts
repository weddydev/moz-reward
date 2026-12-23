import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ANALYTICS_RANGES, analyticsWindow } from "@/lib/dashboard/analytics";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { readAnalytics, readTopCustomers } from "@/server/repos/analytics";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { executionMs, explainAs, recordStatements, unkeyedScans } from "../support/explain";

/**
 * P2-07 acceptance: with a 50k-row ledger for the shop, each Analytics query runs in < 100 ms for 7, 30 and 90
 * days, on an index scan, never a sequential scan of the ledger. Opt-in, never in `test:int`: `pnpm test:scale`.
 * Same seed and method as tests/scale/dashboard.scale.test.ts (P2-01): the repo's own statements, recorded and
 * EXPLAINed (ANALYZE, BUFFERS) under the role and RLS settings they ran with (KI-358). The two
 * definers (repeat visitors, 0049; the directory naming the top customers, 0040) are timed whole: their plan here is
 * a function scan (the repeat body's index scans: DECISIONS 1 Dec "P2-07 analytics").
 */
const TARGET_ROWS = Number(process.env.SCALE_LEDGER_ROWS ?? 50_000);
const OTHER_SHOPS = 9;
const MEMBERS = 4_000;
const DAYS = 180;
const LIMIT_MS = 100;

const rowsOf = (res: unknown): Record<string, unknown>[] =>
  Array.isArray(res)
    ? (res as Record<string, unknown>[])
    : ((res as { rows?: Record<string, unknown>[] }).rows ?? []);

/** The grown tables: every read of them outside the two definers must be keyed. */
const GROWN = ["ledger_entries", "memberships"] as const;

describe("[P2-07] analytics queries on a 50k-row ledger", () => {
  it(
    `each analytics query < ${String(LIMIT_MS)} ms for 7/30/90 days, index scans, no seq scan on the ledger`,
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
      const lines = [
        `[P2-07] ${String(TARGET_ROWS)} ledger rows for the shop (+${String(TARGET_ROWS)} in ${String(OTHER_SHOPS)} other shops), ${String(MEMBERS)} members each`,
      ];
      // Collected, so the report (every plan) is written before the verdict.
      const failures: string[] = [];
      for (const range of ANALYTICS_RANGES) {
        const { from, to } = analyticsWindow(new Date(), range);
        const sent = await recordStatements(async () => {
          const read = await readAnalytics(scope, { from, to });
          expect([...read.daily.values()].some((d) => d.visits > 0)).toBe(true);
          expect((await readTopCustomers(scope, { from, to })).length).toBeGreaterThan(0);
        });
        // ledger, repeat (definer), members, offer claims, top ranking, directory names (definer)
        expect(sent).toHaveLength(6);
        for (const [i, stmt] of sent.entries()) {
          const definer = /FROM public\.shop_\w+\(/.test(stmt.query);
          const plan = await explainAs(stmt, { analyze: 1 });
          const ms = executionMs(plan);
          const name = `${String(range)} days, query ${String(i + 1)}${definer ? " (definer)" : ""}`;
          lines.push(`--- ${name}: ${ms.toFixed(3)} ms ---`, plan);
          if (!(ms < LIMIT_MS)) failures.push(`${name}: ${ms.toFixed(1)} ms`);
          if (/Seq Scan on ledger_entries/.test(plan))
            failures.push(`${name}: seq scan on the ledger`);
          // The period read of one shop's ledger: the shop alone as the key would grow with its history.
          if (
            /FROM ledger_entries/.test(stmt.query) &&
            !plan.includes("ledger_entries_shop_created_idx")
          )
            failures.push(`${name}: not on ledger_entries_shop_created_idx`);
          for (const scan of unkeyedScans(await explainAs(stmt, { forceIndex: true }), GROWN))
            failures.push(`${name}: unkeyed: ${scan}`);
        }
      }
      const report = lines.join("\n");
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p2-07-analytics-explain.txt", report);
      expect(failures).toEqual([]);
      process.stderr.write(
        `${report
          .split("\n")
          .filter((l) => l.startsWith("---") || l.startsWith("[P2"))
          .join("\n")}\n`,
      );
    },
  );
});
