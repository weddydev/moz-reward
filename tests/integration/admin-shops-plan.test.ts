import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { addDays, londonDate } from "@/lib/time";
import { type AdminScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { shops } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { readRestorePlan } from "@/server/repos/admin-shops";
import { restoreShop, suspendShop } from "@/server/services/admin-shops";
import { scanAward } from "@/server/services/scan-awards";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setShopPlan,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * P2-12 step F, C-144 (plan docs/phases/P2-12-plan.md §6; PRODUCT §15 state matrix): a suspended or closed shop
 * approves no request and awards nothing by scan (`assertPlanAllows("approve")`), and a restore stores the status
 * the plan's dates give today (`planStatusOn`), read for support through the narrow `restore_shop_plan` definer.
 */
const DENIED = "42501";
const IP = "203.0.113.7";
const REASON = "Repeated complaints about refused redemptions.";
const SUSPENDED = "This shop is suspended. Contact Moz Rewards support for help.";

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

async function world() {
  const [shop, ownerUser, ana] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeProgramme(shop.id, 1_000, { milestones: [], streak: null }),
  ]);
  const card = await makeCustomerProfile(ana.id, { fullName: "Ana Pereira" });
  const member = await makeMembership(ana.id, shop.id);
  const [owner, support] = await Promise.all([admin("owner"), admin("support")]);
  return {
    shop,
    member,
    anaId: card.memberId,
    shopOwner: mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" }),
    owner,
    support,
  };
}

let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => {
  w = await world();
});

/** Sets the stored status as the table owner (the status guard binds the app roles only). */
const setStatus = (status: "suspended" | "closed") =>
  db()
    .update(shops)
    .set(status === "closed" ? { status, closedAt: new Date() } : { status })
    .where(eq(shops.id, w.shop.id));

const statusNow = async (): Promise<string | undefined> =>
  (await db().select({ s: shops.status }).from(shops).where(eq(shops.id, w.shop.id)))[0]?.s;

describe("[P2-12] C-144 approvals and scan awards follow the state matrix", () => {
  it("an active shop approves; a suspended or closed one refuses with PLAN_RESTRICTED and writes nothing", async () => {
    await expect(approvedVisit(w.member)).resolves.toMatchObject({ outcome: "approved" });
    for (const status of ["suspended", "closed"] as const) {
      await setStatus(status);
      // A fresh member each time: approvedVisit's request row stays open when the approval is refused.
      const member = await makeMembership((await makeUser()).id, w.shop.id);
      const err = await failure(() => approvedVisit(member));
      expect(err.code, status).toBe("PLAN_RESTRICTED");
      if (status === "suspended") expect(err.message).toBe(SUSPENDED);
    }
  });

  it("a scan award in a suspended shop is refused before any request is kept", async () => {
    await setStatus("suspended");
    const err = await failure(() =>
      transaction(w.shopOwner, (tx) =>
        scanAward(
          w.shopOwner,
          { idempotencyKey: newId(), amountPence: 1_000, member: { memberId: w.anaId } },
          tx,
        ),
      ),
    );
    expect(err.code).toBe("PLAN_RESTRICTED");
    const kept = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM point_requests WHERE shop_id = ${w.shop.id}`,
    );
    expect(kept[0]?.n).toBe(0);
  });
});

describe("[P2-12] C-144 restore stores the plan's dated state", () => {
  const today = londonDate(new Date());
  const cases = [
    { plan: { type: "lifetime" as const }, to: "active" },
    { plan: { type: "monthly" as const, expiresOn: addDays(today, 60) }, to: "active" },
    { plan: { type: "monthly" as const, expiresOn: addDays(today, 5) }, to: "expiring" },
    { plan: { type: "monthly" as const, expiresOn: addDays(today, -3) }, to: "grace" },
    { plan: { type: "monthly" as const, expiresOn: addDays(today, -10) }, to: "restricted" },
    { plan: null, to: "active" },
  ];
  for (const { plan, to } of cases) {
    const label =
      plan === null ? "no plan" : plan.type === "lifetime" ? "lifetime" : plan.expiresOn;
    it(`support restores a shop whose plan is ${label === today ? "today" : label} → ${to}`, async () => {
      if (plan) await setShopPlan(w.shop.id, plan);
      await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
      const out = await restoreShop(w.support, {
        shopId: w.shop.id,
        reason: "Complaints resolved with the owner.",
        ip: IP,
      });
      expect(out.status).toBe(to);
      expect(await statusNow()).toBe(to);
    });
  }

  it("restore_shop_plan: owner/support of a suspended shop only; finance and moderator refused; others no row", async () => {
    await setShopPlan(w.shop.id, { type: "lifetime" });
    const read = (scope: AdminScope) =>
      transaction(scope, (tx) => readRestorePlan(scope, tx, w.shop.id));
    expect(await read(w.support), "active shop").toBeNull();
    await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    expect(await read(w.support)).toEqual({ type: "lifetime", expiresOn: null });
    expect(await read(w.owner)).toEqual({ type: "lifetime", expiresOn: null });
    for (const role of ["finance", "moderator"] as const) {
      const scope = await admin(role);
      expect(await pgCode(() => read(scope)), role).toBe(DENIED);
    }
    // A shop scope (the shop's own owner) can't call it either.
    expect(
      await pgCode(() =>
        withScope(w.shopOwner, (q) =>
          q.execute(sql`SELECT * FROM restore_shop_plan(${w.shop.id}::uuid)`),
        ),
      ),
    ).toBe(DENIED);
  });
});
