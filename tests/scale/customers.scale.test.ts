import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { londonMonthStart } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { privateStorage } from "@/server/integrations/storage";
import { EXPORT_BATCH, runCustomerExportJob } from "@/server/jobs/customer-export-job";
import { SWEEPS } from "@/server/ops/sweeps";
import { transaction } from "@/server/repos/_base";
import { customerExportKey, type ExportCursor, exportBatch } from "@/server/repos/customer-exports";
import { readCustomerDirectory } from "@/server/repos/customers";
import { refreshShopTopSpenders } from "@/server/repos/top-spenders";
import { requestCustomerExport } from "@/server/services/customer-export";
import { makeProgramme, makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { executionMs, explainAs, recordStatements, unkeyedScans } from "../support/explain";

/**
 * P2-03 acceptance: the Customers table's page query on a 50k-member shop runs in < 100 ms (EXPLAIN ANALYZE of the
 * definer call, as the app role under the owner's scope), for every sort, every segment, a name search and a later
 * keyset page; the tab counts too. Opt-in, never in `test:int` (seconds of seeding): `pnpm test:scale`.
 *
 * Each call is made 7 times on one connection before the measured EXPLAIN, so PL/pgSQL is past its five custom
 * plans and the number is the cached generic plan production runs. The target shop has 50k members (profiles with
 * names, visits, progress) and 50k approved requests over 180 days (some reversed); four other shops add 40k more
 * members, so the shop filter has real work to do. Top 10% and the counts read the nightly snapshot (0041), taken
 * first as the worker would; the live fallback and the refresh itself are reported, not held to the page limit.
 *
 * Edge case "export of a shop with > 10k members": the owner's CSV export runs through the real job on the same
 * shop (keyset batches of EXPORT_BATCH): every active member lands in the file once, and the slowest batch stays
 * far under the worker's 60 s statement limit (and the 5 s test-pool limit it actually runs under here).
 */
const MEMBERS = Number(process.env.SCALE_CUSTOMERS ?? 50_000);
const OTHER_SHOPS = 4;
const OTHER_MEMBERS = 10_000;
const LIMIT_MS = 100;
const EXPORT_BATCH_LIMIT_MS = 1_000;
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

const rowsOf = (res: unknown): Record<string, unknown>[] =>
  Array.isArray(res)
    ? (res as Record<string, unknown>[])
    : ((res as { rows?: Record<string, unknown>[] }).rows ?? []);

describe("[P2-03] Customers directory on a 50k-member shop", () => {
  it(
    `each page query and the segment counts < ${String(LIMIT_MS)} ms`,
    { timeout: 15 * 60_000 },
    async () => {
      const owner = await makeUser();
      const shops = await Promise.all(
        Array.from({ length: OTHER_SHOPS + 1 }, () => makeShop({ status: "active" })),
      );
      const target = shops[0];
      if (!target) throw new Error("no shop");
      await makeStaff(target.id, owner.id, "owner");
      await makeProgramme(target.id, 1_000);
      const others = shops.slice(1).map((s) => s.id);

      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`SET LOCAL statement_timeout = 0`);
        await tx.execute(sql`
          CREATE TEMP TABLE scale_c ON COMMIT DROP AS
          SELECT gen_random_uuid() AS id, gen_random_uuid() AS uid, g,
                 CASE WHEN g <= ${MEMBERS} THEN ${target.id}::uuid
                      ELSE (${`{${others.join(",")}}`}::uuid[])[1 + g % ${OTHER_SHOPS}] END AS shop_id,
                 now() - (random() * 400) * interval '1 day' AS joined_at
            FROM generate_series(1, ${MEMBERS + OTHER_SHOPS * OTHER_MEMBERS}) g`);
        await tx.execute(sql`
          INSERT INTO users (id, name, email, email_verified)
          SELECT uid, 'Scale customer', 'scale-c-' || uid || '@test.moz.invalid', true FROM scale_c`);
        // Member IDs: g in base 30 over the member-ID alphabet (unique, valid format).
        await tx.execute(sql`
          INSERT INTO customer_profiles (user_id, full_name, member_id)
          SELECT uid,
                 -- P4-10: one name in 250 is Chinese (2-character searches); the rest Latin.
                 CASE WHEN g % 250 = 0 THEN '王小明 ' || g ELSE
                 (ARRAY['Aisha','Ben','Chloe','Dev','Ella','Faisal','Grace','Hamza','Isla','Jack'])[1 + g % 10]
                   || ' ' || (ARRAY['Khan','Smith','Ali','Jones','Patel','Brown','Ahmed','Taylor'])[1 + (g / 10) % 8]
                   || ' ' || g END,
                 (SELECT string_agg(substr(${ALPHABET}, 1 + ((g / (30 ^ k)::bigint) % 30)::int, 1), '' ORDER BY k DESC)
                    FROM generate_series(0, 5) k)
            FROM scale_c`);
        await tx.execute(sql`
          INSERT INTO memberships (id, user_id, shop_id, joined_at, purchase_count, last_visit_at, progress_gold,
                                   left_at)
          SELECT id, uid, shop_id, joined_at, g % 40,
                 CASE WHEN g % 7 = 0 THEN NULL ELSE joined_at + (now() - joined_at) * random() END,
                 (g * 37) % 1000,
                 CASE WHEN g % 50 = 0 THEN now() - interval '3 days' END
            FROM scale_c`);
        await tx.execute(sql`
          INSERT INTO point_requests (id, membership_id, user_id, shop_id, idempotency_key, requested_at, status,
                                      decided_at, decided_by, amount_pence, award_gold)
          SELECT gen_random_uuid(), c.id, c.uid, c.shop_id, gen_random_uuid(), t, 'approved', t, ${owner.id}::uuid,
                 100 + (c.g * 13) % 5000, 10
            FROM scale_c c, LATERAL (SELECT now() - (random() * 180 + c.g * 0) * interval '1 day' AS t) x
           WHERE c.g <= ${MEMBERS}`);
        // One request in 20 gets a receipt with a reversal (the spend leaves it out).
        await tx.execute(sql`
          WITH r AS (
            SELECT id, membership_id, shop_id, row_number() OVER () AS n FROM point_requests
             WHERE shop_id = ${target.id}::uuid)
          INSERT INTO receipts (id, shop_id, membership_id, request_id, number, data, created_by)
          SELECT gen_random_uuid(), shop_id, membership_id, id, n, '{}'::jsonb, ${owner.id}::uuid FROM r`);
        await tx.execute(sql`
          INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, receipt_id, idempotency_key)
          SELECT gen_random_uuid(), membership_id, shop_id, 'reversal', -10, id, id || ':reversal'
            FROM receipts WHERE shop_id = ${target.id}::uuid AND number % 20 = 0`);
      });
      for (const t of [
        "users",
        "customer_profiles",
        "memberships",
        "point_requests",
        "receipts",
        "ledger_entries",
      ]) {
        await db().execute(sql.raw(`ANALYZE ${t}`));
      }

      const scope = mintShopScope({ userId: owner.id, shopId: target.id, role: "owner" });
      const now = new Date();
      const month = londonMonthStart(now).toISOString();
      // Production path (DECISIONS 29 Nov): the nightly job has ranked the shop; the pages read its snapshot.
      const refreshStart = performance.now();
      const ranked = await refreshShopTopSpenders(
        systemScope("P2-03 scale test: the nightly top-spenders job"),
        target.id,
        now,
      );
      const refreshMs = performance.now() - refreshStart;
      expect(ranked).toBeGreaterThan(0);
      const second = await readCustomerDirectory(scope, {
        now,
        segment: "all",
        sort: "recent",
        search: null,
        after: null,
        limit: 25,
      });
      expect(second.rows).toHaveLength(25);
      const after = second.next;
      if (!after) throw new Error("no next page");

      const call = (segment: string, sort: string, pattern: string | null, cursor: boolean) =>
        `SELECT * FROM public.shop_customer_directory('${now.toISOString()}'::timestamptz, '${month}'::timestamptz,
           '${segment}', '${sort}', ${pattern === null ? "NULL" : `'${pattern}'`}, NULL, NULL,
           ${cursor ? `${after.num}::bigint, '${after.id}'::uuid` : "NULL, NULL"}, 25)`;
      const cases: [string, string][] = [
        ["all · recent", call("all", "recent", null, false)],
        ["all · joined", call("all", "joined", null, false)],
        ["all · visits", call("all", "visits", null, false)],
        ["all · recent, page 2", call("all", "recent", null, true)],
        ["lapsed", call("lapsed", "recent", null, false)],
        ["close to reward", call("close", "recent", null, false)],
        ["top 10%", call("top", "recent", null, false)],
        ["new this month", call("new", "recent", null, false)],
        ["search 'khan'", call("all", "recent", "khan", false)],
        ["search 'KHÁN' (folded to 'khan', P4-10)", call("all", "recent", "KHÁN", false)],
        ["search '4242' (rare)", call("all", "recent", "4242", false)],
        // P4-10 [3]: 2 characters have no trigram; the probe walks this shop's members only.
        ["search '小明' (2 characters, 200 hits)", call("all", "recent", "小明", false)],
        [
          "search '李娜' (2 characters, no hit: the whole shop walked)",
          call("all", "recent", "李娜", false),
        ],
        [
          "segment counts",
          `SELECT * FROM public.shop_customer_segment_counts('${now.toISOString()}'::timestamptz, '${month}'::timestamptz)`,
        ],
      ];
      const lines = [
        `[P2-03] ${String(MEMBERS)} members in the shop (+${String(OTHER_SHOPS * OTHER_MEMBERS)} in ${String(OTHER_SHOPS)} other shops), ${String(MEMBERS)} approved requests; limit ${String(LIMIT_MS)} ms`,
        `nightly refresh of the shop (worker, ${String(ranked)} top spenders): ${refreshMs.toFixed(1)} ms (not a page; the sweep's alarm is ${String(SWEEPS["top-spenders"].maxRunSec)} s for all shops)`,
      ];
      const timings: { name: string; ms: number }[] = [];
      for (const [name, query] of cases) {
        const plan = await transaction(scope, async (tx) => {
          for (let i = 0; i < 7; i += 1) await tx.execute(sql.raw(query));
          return rowsOf(await tx.execute(sql.raw(`EXPLAIN (ANALYZE, BUFFERS) ${query}`)))
            .map((r) => String(r["QUERY PLAN"]))
            .join("\n");
        });
        const ms = Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1] ?? Number.NaN);
        lines.push(`${name}: ${ms.toFixed(1)} ms`);
        timings.push({ name, ms });
      }
      // P4-10 [3]: the short probe's own statement (its text from pg_proc, the function's settings) on the 50k shop:
      // no trigram index (it would read every profile of the platform), driven by the shop's memberships.
      const [fn] = (await db().execute(
        sql`SELECT prosrc FROM pg_proc WHERE proname = 'shop_search_hits_short'`,
      )) as unknown as { prosrc: string }[];
      const src = fn?.prosrc ?? "";
      const probe = (/RETURN ARRAY\(([\s\S]*)\);\s*END;/.exec(src)?.[1] ?? "")
        .replace(/\bp_shop\b/g, `'${target.id}'::uuid`)
        .replace(/\bp_pattern\b/g, "'%李娜%'")
        .replace(/\bp_member_id\b/g, "NULL")
        .replace(/\bp_cap\b/g, "2001");
      expect(probe).toContain("public.memberships");
      // As its caller's owner `moz_rls`, under the settings of a real directory read (KI-358).
      const [read] = await recordStatements(() =>
        readCustomerDirectory(scope, {
          now,
          segment: "all",
          sort: "recent",
          search: null,
          after: null,
          limit: 25,
        }),
      );
      if (!read) throw new Error("the directory read was not recorded");
      const shortPlan = await explainAs(
        { ...read, query: probe, params: [] },
        {
          as: "moz_rls",
          off: ["enable_hashjoin", "enable_mergejoin", "enable_seqscan"],
          analyze: 0,
        },
      );
      const shortMs = executionMs(shortPlan);
      lines.push(
        `short probe '李娜' on its own (whole shop walked): ${shortMs.toFixed(1)} ms; trigram index used: ${String(/full_name.*trgm/.test(shortPlan))}`,
      );
      timings.push({ name: "short probe on its own", ms: shortMs });
      expect(shortPlan, "the 2-character probe never uses a trigram index").not.toMatch(
        /full_name.*trgm/,
      );
      expect(shortPlan).toMatch(/memberships/);
      expect(unkeyedScans(shortPlan, ["memberships", "customer_profiles"])).toEqual([]);
      // Degraded mode (no snapshot in 26 h, e.g. the worker down): the live ranking, reported, not held to the limit.
      const live = await transaction(scope, async (tx) => {
        for (let i = 0; i < 7; i += 1)
          await tx.execute(
            sql.raw(
              `SELECT * FROM public.shop_customer_segment_counts('${now.toISOString()}'::timestamptz + interval '27 hours', '${month}'::timestamptz)`,
            ),
          );
        return rowsOf(
          await tx.execute(
            sql.raw(
              `EXPLAIN (ANALYZE) SELECT * FROM public.shop_customer_segment_counts('${now.toISOString()}'::timestamptz + interval '27 hours', '${month}'::timestamptz)`,
            ),
          ),
        )
          .map((r) => String(r["QUERY PLAN"]))
          .join("\n");
      });
      const liveMs = Number(/Execution Time: ([\d.]+) ms/.exec(live)?.[1] ?? Number.NaN);
      lines.push(
        `segment counts, live fallback (snapshot stale; informational): ${liveMs.toFixed(1)} ms`,
      );
      // The whole shop exported through the job (the worker's path), then the batches walked once more on their
      // own to time the slowest (the deepest keyset page included).
      const active = rowsOf(
        await db().execute(sql`
          SELECT count(*)::int AS n FROM memberships m
            JOIN customer_profiles p ON p.user_id = m.user_id AND p.erased_at IS NULL
           WHERE m.shop_id = ${target.id}::uuid AND m.left_at IS NULL`),
      )[0]?.["n"];
      const sessionId = newId();
      await storeStepUpGrant({
        sessionId,
        userId: owner.id,
        shopId: target.id,
        purpose: "customer-export",
      });
      const requested = await requestCustomerExport(scope, { sessionId, ip: "198.51.100.250" });
      expect(requested.status).toBe("queued");
      const jobStart = performance.now();
      const job = await runCustomerExportJob({ exportId: requested.exportId }, scope);
      const jobMs = performance.now() - jobStart;
      if (!("rows" in job)) throw new Error(`export job did not finish: ${JSON.stringify(job)}`);
      const file = await privateStorage.get(
        customerExportKey({ id: requested.exportId, shopId: target.id }),
      );
      const csvLines = (file?.body.toString("utf8") ?? "").split("\r\n").filter((l) => l !== "");
      const sys = systemScope("P2-03 scale test: export batches timed one by one");
      let cursor: ExportCursor | null = null;
      let batches = 0;
      let slowest = 0;
      for (;;) {
        const t0 = performance.now();
        const batch = await exportBatch(sys, target.id, cursor, EXPORT_BATCH);
        slowest = Math.max(slowest, performance.now() - t0);
        batches += 1;
        const last = batch.at(-1);
        if (batch.length < EXPORT_BATCH || !last) break;
        cursor = last.cursor;
      }
      lines.push(
        `export job (${String(job.rows)} active members, ${String(batches)} batches of ${String(EXPORT_BATCH)}, ${(job.bytes / 1024).toFixed(0)} KiB): ${jobMs.toFixed(0)} ms; slowest batch ${slowest.toFixed(1)} ms (limit ${String(EXPORT_BATCH_LIMIT_MS)} ms)`,
      );
      const report = lines.join("\n");
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p2-03-customers-explain.txt", report);
      process.stderr.write(`${report}\n`);
      for (const t of timings) expect(t.ms, `${t.name} execution time`).toBeLessThan(LIMIT_MS);
      expect(job.rows).toBe(active);
      expect(csvLines).toHaveLength(job.rows + 1); // header + one line per active member
      expect(batches).toBeGreaterThan(10);
      expect(slowest, "slowest export batch").toBeLessThan(EXPORT_BATCH_LIMIT_MS);
    },
  );
});
