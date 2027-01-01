import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { NO_PLAN_PRICES, type PlanPrices } from "@/lib/plan-prices";
import { type AdminScope, mintShopScope, publicScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { withScope } from "@/server/repos/_base";
import {
  PRICES_CHANGED_MESSAGE,
  readPublicPlanPrices,
  savePlanPrices,
} from "@/server/services/plan-prices";
import { makeShop, makeUser } from "../fixtures/factories";
import { admin, IP } from "../support/billing";

/** IC-5 step F: the plan prices outside the UK (0166), read by everyone and changed by the admin owner alone. */

const PROVISIONAL: PlanPrices = {
  SAR: { monthly: 9_500, lifetime: 149_900 },
  INR: { monthly: 199_900, lifetime: 2_999_900 },
  PKR: { monthly: 699_900, lifetime: 9_999_900 },
};
const visitor = publicScope("test: a visitor of /join");

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "error";
  }
  return undefined;
}
/** A save from a card that was just loaded. */
const save = async (by: AdminScope, next: PlanPrices): Promise<unknown> =>
  savePlanPrices(by, { ...next, expected: await readPublicPlanPrices() }, IP);
const saves = async (): Promise<Array<{ meta: unknown }>> => [
  ...(await db().execute<{ meta: unknown }>(
    sql`SELECT meta FROM audit_logs WHERE action = 'plan_prices.save' ORDER BY id`,
  )),
];

describe("[IC-5] plan prices outside the UK", () => {
  let owner: AdminScope;
  beforeAll(async () => {
    // Every test file starts with empty tables, so the rows come from the migration's own statement again.
    const migration = readFileSync("drizzle/0166_ic_5_plan_prices.sql", "utf8");
    const insert = /INSERT INTO plan_prices [^;]+;/.exec(migration)?.[0];
    if (!insert) throw new Error("0166 inserts no prices");
    await db().execute(sql.raw(insert));
    owner = await admin("owner");
  });
  afterEach(async () => {
    await save(owner, PROVISIONAL);
  });

  it("[IC-5] the migration saves the provisional prices, and a visitor reads them", async () => {
    expect(await readPublicPlanPrices()).toEqual(PROVISIONAL);
  });

  it("[IC-5] the owner changes and empties prices; only what changed is written and audited", async () => {
    const before = (await saves()).length;
    const next = { ...PROVISIONAL, SAR: { monthly: 9_900, lifetime: null } };
    await save(owner, next);
    expect(await readPublicPlanPrices()).toEqual(next);
    await save(owner, next); // the same again: no write, no audit row
    const rows = await saves();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)?.meta).toEqual({
      changes: {
        SAR: {
          from: { monthly: 9_500, lifetime: 149_900 },
          to: { monthly: 9_900, lifetime: null },
        },
      },
    });
    const [row] = await db().execute<{ entity: string; actor: string }>(
      sql`SELECT entity, actor_id AS actor FROM audit_logs
          WHERE action = ${"plan_prices.save"} ORDER BY id DESC LIMIT 1`,
    );
    expect(row).toEqual({ entity: "plan_prices", actor: owner.userId });
  });

  it("[P5-14] a stale card puts no old price back; a retry of the same save is answered as saved", async () => {
    const other = await admin("owner");
    const first = { ...PROVISIONAL, SAR: { monthly: 9_900, lifetime: 149_900 } };
    const second = { ...PROVISIONAL, INR: { monthly: 249_900, lifetime: 2_999_900 } };
    const before = (await saves()).length;
    // Both owners loaded the provisional prices and save at once: one is written, the other refused whole.
    const results = await Promise.allSettled([
      savePlanPrices(owner, { ...first, expected: PROVISIONAL }, IP),
      savePlanPrices(other, { ...second, expected: PROVISIONAL }, IP),
    ]);
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason).toMatchObject({ code: "CONFLICT", message: PRICES_CHANGED_MESSAGE });
    const winner = results[0].status === "fulfilled" ? first : second;
    expect(await readPublicPlanPrices()).toEqual(winner);
    // The winner's answer got lost: the same save again is no conflict and writes nothing.
    await savePlanPrices(owner, { ...winner, expected: PROVISIONAL }, IP);
    expect(await saves()).toHaveLength(before + 1);
  });

  it("[IC-5] the service refuses every other admin role and a bad price", async () => {
    for (const role of ["finance", "support", "moderator"] as const) {
      await expect(save(await admin(role), NO_PLAN_PRICES)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    await expect(
      save(owner, { ...PROVISIONAL, INR: { monthly: 0, lifetime: null } }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await readPublicPlanPrices()).toEqual(PROVISIONAL);
  });

  it("[IC-5] the database alone refuses a write by anyone but the owner, signed with their own id", async () => {
    const other = await makeUser();
    const shop = await makeShop();
    const by = async (
      scope: Parameters<typeof withScope>[0],
      userId: string,
    ): Promise<number | string | undefined> => {
      let n = 0;
      const code = await pgCode(async () => {
        const res = await withScope(scope, (q) =>
          q.execute(
            sql`UPDATE plan_prices SET monthly_minor = 1, updated_by = ${userId} WHERE currency = 'SAR'`,
          ),
        );
        n = res.count;
      });
      return code ?? n;
    };
    const finance = await admin("finance");
    const shopOwner = mintShopScope({ userId: other.id, shopId: shop.id, role: "owner" });
    expect(await by(visitor, other.id)).toBe(0);
    expect(await by(shopOwner, other.id)).toBe(0);
    expect(await by(finance, finance.userId)).toBe(0);
    expect(await by(owner, other.id)).toBe("42501"); // the owner, signing as someone else
    expect(await by(systemScope("test: plan prices"), other.id)).toBe("42501"); // the worker: no grant
    expect(await readPublicPlanPrices()).toEqual(PROVISIONAL);
  });

  it("[IC-5] nobody adds or removes a currency, and who saved a price can't be read", async () => {
    const run = (q: ReturnType<typeof sql>) => pgCode(() => withScope(owner, (d) => d.execute(q)));
    expect(await run(sql`DELETE FROM plan_prices`)).toBe("42501");
    expect(await run(sql`INSERT INTO plan_prices (currency) VALUES ('GBP')`)).toBe("42501");
    expect(await run(sql`SELECT updated_by FROM plan_prices`)).toBe("42501");
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE plan_prices SET monthly_minor = 50000001 WHERE currency = 'SAR'`),
      ),
    ).toBe("23514");
  });
});
