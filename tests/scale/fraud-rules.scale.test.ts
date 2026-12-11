import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { observeQueries, testOwnerDb as db } from "@/server/db/client";
import { checkAward } from "@/server/jobs/fraud-award-check";
import { flagRequestDistance } from "@/server/jobs/fraud-request-distance";
import { createAlerter } from "@/server/ops/alerts";
import { limiterRedis } from "@/server/security/rate-limit";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * [P4-08] the fraud rules' cost doesn't grow with the ledger (P4-08 acceptance: "EXPLAIN shows index/aggregate lookups
 * only, measured at 50k and 500k ledger rows"). Opt-in, never in `test:int`: `pnpm test:scale`.
 *
 * The ledger (approved requests, their receipts and `earn` rows, spread over 100 shops) is generated in SQL past the
 * app's triggers (`session_replication_role = replica`), then analysed. A real award is then checked by the
 * `fraud:award-check` job (rules 1–5 and 9) and a far points request by `fraud:request-distance` (rule 10) while
 * every statement they send is recorded; each recorded statement is EXPLAINed with its own parameters, and no plan
 * may scan the ledger, receipts, requests or memberships (the grown tables) sequentially. `referrals` and
 * `shop_staff` (and `fraud_flags`) aren't grown here (a planner rightly scans a near-empty table), so their statements are EXPLAINed a
 * second time with `enable_seqscan = off` to prove an index path exists for them. The plans go to
 * `test-results/fraud-rules-explain.txt` (the SESSION_LOG evidence).
 */
const SIZES = [50_000, 500_000] as const;
const SHOPS = 100;
const BIG = /Seq Scan on (ledger_entries|receipts|point_requests|memberships)\b/;
const SMALL = /Seq Scan on (referrals|shop_staff|fraud_flags)\b/;

type Unsafe = { unsafe: (q: string, params?: unknown[]) => Promise<Record<string, unknown>[]> };
type PgClient = Unsafe & { begin: <T>(fn: (tx: Unsafe) => Promise<T>) => Promise<T> };
const client = (): PgClient => (db() as unknown as { $client: PgClient }).$client;

const quiet = () => ({
  alerter: createAlerter({
    redis: limiterRedis,
    send: async () => {},
    windowMs: 1,
    keyPrefix: `t-${newId()}`,
  }),
});

/**
 * Adds `rows` approved visits (request + receipt + earn row each) across the seeded shops; receipt numbers continue
 * after `from` so a second growth step doesn't collide with the first.
 */
async function growLedger(
  rows: number,
  from: number,
  ownerId: string,
  shopIds: string[],
): Promise<void> {
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`SET LOCAL statement_timeout = 0`);
    await tx.execute(sql`
      CREATE TEMP TABLE scale_v ON COMMIT DROP AS
      SELECT gen_random_uuid() AS req, gen_random_uuid() AS rec, gen_random_uuid() AS mem, gen_random_uuid() AS uid,
             (${`{${shopIds.join(",")}}`}::uuid[])[1 + g % ${SHOPS}] AS shop_id,
             now() - (g % 365) * interval '1 day' AS t, g
        FROM generate_series(${from + 1}::int, ${from + rows}::int) g`);
    await tx.execute(sql`
      INSERT INTO memberships (id, user_id, shop_id, joined_at)
      SELECT mem, uid, shop_id, t - interval '1 day' FROM scale_v`);
    await tx.execute(sql`
      INSERT INTO point_requests (id, membership_id, user_id, shop_id, idempotency_key, requested_at, status,
                                  decided_at, decided_by, amount_pence, award_gold)
      SELECT req, mem, uid, shop_id, gen_random_uuid(), t, 'approved', t, ${ownerId}::uuid, 450, 45 FROM scale_v`);
    await tx.execute(sql`
      INSERT INTO receipts (id, shop_id, membership_id, request_id, number, data, created_by, created_at)
      SELECT rec, shop_id, mem, req,
             1_000_000 + g, '{}'::jsonb, ${ownerId}::uuid, t FROM scale_v`);
    await tx.execute(sql`
      INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, request_id, receipt_id, idempotency_key,
                                  created_at)
      SELECT gen_random_uuid(), mem, shop_id, 'earn', 45, req, rec, req || ':earn', t FROM scale_v`);
  });
  for (const t of [
    "memberships",
    "point_requests",
    "receipts",
    "ledger_entries",
    "referrals",
    "shop_staff",
  ])
    await db().execute(sql.raw(`ANALYZE ${t}`));
}

/** Every statement `run` sends (the RLS settings excepted), EXPLAINed with its parameters. */
async function explainAll(
  run: () => Promise<unknown>,
): Promise<{ query: string; plan: string; forcedPlan: string }[]> {
  const seen: { query: string; params: unknown[] }[] = [];
  const stop = observeQueries((query, params) => {
    seen.push({ query, params: [...params] });
  });
  try {
    await run();
  } finally {
    stop();
  }
  const out: { query: string; plan: string; forcedPlan: string }[] = [];
  for (const { query, params } of seen) {
    if (!/^\s*(select|insert|update|with)\b/i.test(query) || /set_config\(/i.test(query)) continue;
    const text = (rows: Record<string, unknown>[]) =>
      rows.map((r) => String(r["QUERY PLAN"])).join("\n");
    const rows = await client().unsafe(`EXPLAIN ${query}`, params);
    const forced = await client().begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      return tx.unsafe(`EXPLAIN ${query}`, params);
    });
    out.push({ query, plan: text(rows), forcedPlan: text(forced) });
  }
  return out;
}

describe("[P4-08] fraud rules at scale: cost independent of the ledger", () => {
  it(
    "[P4-08] at 50k and 500k ledger rows every rule statement uses index or aggregate lookups only",
    { timeout: 30 * 60_000 },
    async () => {
      const ownerUser = await makeUser();
      const shops = await Promise.all(
        Array.from({ length: SHOPS }, () => makeShop({ status: "active" })),
      );
      await Promise.all(shops.map((s) => makeStaff(s.id, ownerUser.id, "owner")));
      const shopIds = shops.map((s) => s.id);
      const report: string[] = [];
      let total = 0;
      for (const size of SIZES) {
        await growLedger(size - total, total, ownerUser.id, shopIds);
        total = size;
        const [{ n } = { n: 0 }] = await db().execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM ledger_entries`,
        );
        expect(n).toBeGreaterThanOrEqual(size);

        // A real award at a fresh shop, and a far points request.
        const shop = await makeShop({ status: "active", location: { lng: -2.2426, lat: 53.4808 } });
        const owner = await makeUser();
        await Promise.all([makeStaff(shop.id, owner.id, "owner"), makeProgramme(shop.id, 1_000)]);
        const customer = await makeUser();
        const member = await makeMembership(customer.id, shop.id);
        const { receiptId, requestId } = await approvedVisit(member, { amountPence: 450 });
        const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
        const award = await explainAll(() => checkAward({ receiptId, requestId }, scope, quiet()));
        const distance = await explainAll(() =>
          flagRequestDistance(
            { requestId, distanceKm: 10.2 },
            mintCustomerScope({ userId: customer.id }),
            quiet(),
          ),
        );
        const plans = [...award, ...distance];
        expect(plans.length).toBeGreaterThan(5);
        report.push(`== ${String(n)} ledger rows ==`);
        for (const p of plans) {
          report.push(`-- ${p.query.replace(/\s+/g, " ").slice(0, 300)}`, p.plan, "");
          expect(p.plan, p.query).not.toMatch(BIG);
          expect(p.forcedPlan, p.query).not.toMatch(SMALL);
        }
      }
      mkdirSync("test-results", { recursive: true });
      writeFileSync("test-results/fraud-rules-explain.txt", report.join("\n"));
    },
  );
});
