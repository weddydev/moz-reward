import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimOfferAction, confirmClaimAction } from "@/features/offer-claims/actions";
import type { ShopId } from "@/lib/brand";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import { guessChance, REDEEM } from "@/lib/loyalty/redeem";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintAdminScope, mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db, type Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import {
  adminMembers,
  auditLogs,
  memberships,
  notifications,
  offerClaims,
  offers,
  privateOffers,
  redemptionCodes,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { countLiveClaimCodes, insertOwnClaim } from "@/server/repos/offer-claims";
import { limiterRedis, ratelimitRedis } from "@/server/security/rate-limit";
import { attemptWeight } from "@/server/security/redeem-guard";
import { leaveShop } from "@/server/services/membership";
import {
  CLAIM_MESSAGES,
  claimOffer,
  confirmClaim,
  readRemovableOffers,
  removeOffer,
  showClaimCode,
} from "@/server/services/offer-claims";
import { confirmRedemption } from "@/server/services/redemptions";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-06 step C: claim, Show code, confirm, leave and removal (plan `docs/phases/P3-06-plan.md` §2, §4, §9). */
const HOUR = 3_600_000;
const WRONG = "222222";

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function member(shopId: string, adult = false) {
  const u = await makeUser();
  const { memberId } = await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  await makeMembership(u.id, shopId);
  const scope = mintCustomerScope({ userId: u.id });
  return {
    userId: u.id,
    memberId,
    scope,
    claim: (offerId: string, now?: Date) =>
      transaction(scope, (tx) => claimOffer(scope, offerId, tx, now)),
    show: (claimId: string) => transaction(scope, (tx) => showClaimCode(scope, claimId, tx)),
    leave: () => transaction(scope, (tx) => leaveShop(scope, shopId, tx)),
  };
}

async function team(shopId: string, role: "owner" | "staff" = "staff") {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
}

const signedIn = (userId: string) =>
  loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });
const setOffer = (id: string, set: Partial<typeof offers.$inferInsert>) =>
  db().update(offers).set(set).where(eq(offers.id, id));
const setShop = (id: ShopId, status: ShopStatus) =>
  db()
    .update(shops)
    .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
    .where(eq(shops.id, id));
const claimedCount = async (id: string) =>
  (await db().select({ n: offers.claimedCount }).from(offers).where(eq(offers.id, id)))[0]?.n;

describe("[P3-06] claiming", () => {
  it("[P3-06] a claim gives a code until the offer ends; a second claim is refused", async () => {
    const shop = await makeShop({ status: "active" });
    const ends = new Date(Date.now() + 3 * HOUR);
    const offerId = await makeOffer(shop.id, { endsAt: ends });
    const m = await member(shop.id);
    const c = await m.claim(offerId);
    expect(c.code).toMatch(/^[0-9A-Z]{6}$/);
    expect(c.expiresAt).toBe(ends.getTime());
    const [row] = await db().select().from(redemptionCodes).where(eq(redemptionCodes.id, c.codeId));
    expect(row?.codeHash).not.toContain(c.code);
    const err = await appError(() => m.claim(offerId));
    expect([err.code, err.message]).toEqual(["CONFLICT", CLAIM_MESSAGES.alreadyClaimed]);
    expect(await claimedCount(offerId)).toBe(1);
  });

  // Postgres may reuse a trigger's plan from its sixth run on a connection. A reused plan needs every table its
  // condition names, even behind a false `AND`: forced here, so a missing grant always shows (QA blocker, KI-205).
  it("[P3-06] claiming and Show code work on reused trigger plans", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id);
    const m = await member(shop.id);
    const reused = <T>(run: (tx: Transaction) => Promise<T>): Promise<T> =>
      transaction(m.scope, async (tx) => {
        await tx.execute(sql`SET LOCAL plan_cache_mode = 'force_generic_plan'`);
        return run(tx);
      });
    const claimed = await reused((tx) => claimOffer(m.scope, offerId, tx));
    await reused((tx) => showClaimCode(m.scope, claimed.claimId, tx));
    expect(await claimedCount(offerId)).toBe(1);
  });

  it("[P3-06] the shop may allow more than one claim", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id, { claimsPerCustomer: 2 });
    const m = await member(shop.id);
    await m.claim(offerId);
    await m.claim(offerId);
    expect((await appError(() => m.claim(offerId))).message).toBe(CLAIM_MESSAGES.alreadyClaimed);
  });

  it("[P3-06] claiming on two devices at once claims once", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id);
    const m = await member(shop.id);
    const out = await Promise.allSettled([m.claim(offerId), m.claim(offerId)]);
    expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await claimedCount(offerId)).toBe(1);
  });

  it("[P3-06] the last unit goes to one of two customers; the other reads All claimed", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id, { stockLimit: 1 });
    const [a, b] = await Promise.all([member(shop.id), member(shop.id)]);
    const out = await Promise.allSettled([a.claim(offerId), b.claim(offerId)]);
    expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = out.find((r) => r.status === "rejected");
    expect((lost?.reason as AppError).message).toBe(CLAIM_MESSAGES.allClaimed);
    expect(await claimedCount(offerId)).toBe(1);
  });

  it("[P3-06] the last second still claims; the end doesn't", async () => {
    const shop = await makeShop({ status: "active" });
    const ends = new Date(Date.now() + HOUR);
    const offerId = await makeOffer(shop.id, { endsAt: ends });
    const m = await member(shop.id);
    const err = await appError(() => m.claim(offerId, ends));
    expect(err.message).toBe(CLAIM_MESSAGES.expired);
    await expect(m.claim(offerId, new Date(ends.getTime() - 1))).resolves.toBeTruthy();
  });

  it("[P3-06] a non-member is told to join; 18+ offers need a confirmed adult", async () => {
    const [shop, other] = await Promise.all([
      makeShop({ status: "active", name: "Brew & Bloom" }),
      makeShop({ status: "active" }),
    ]);
    const [offerId, adultOffer] = await Promise.all([
      makeOffer(shop.id),
      makeOffer(shop.id, { ageRestricted: true }),
    ]);
    const outsider = await member(other.id);
    expect((await appError(() => outsider.claim(offerId))).message).toBe(
      CLAIM_MESSAGES.joinFirst("Brew & Bloom"),
    );
    const [minor, adult] = await Promise.all([member(shop.id), member(shop.id, true)]);
    expect((await appError(() => minor.claim(adultOffer))).code).toBe("NOT_FOUND");
    await expect(adult.claim(adultOffer)).resolves.toBeTruthy();
  });

  it("[P3-06] the eleventh live code at a shop is refused and claims nothing", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    for (let i = 0; i < 10; i++) await m.claim(await makeOffer(shop.id));
    const last = await makeOffer(shop.id);
    const err = await appError(() => m.claim(last));
    expect([err.code, err.message]).toEqual(["LIMIT_REACHED", CLAIM_MESSAGES.tooManyCodes]);
    expect(await claimedCount(last)).toBe(0);
  });

  it.each([
    ["active", true],
    ["restricted", true],
    ["suspended", false],
    ["closed", false],
  ] as const)("[P3-06] C-139: a %s shop: claim and confirm allowed = %s", async (status, ok) => {
    const shop = await makeShop({ status: "active" });
    const [first, second] = await Promise.all([makeOffer(shop.id), makeOffer(shop.id)]);
    const [m, staff] = await Promise.all([member(shop.id), team(shop.id)]);
    const c = await m.claim(first);
    await setShop(shop.id, status);
    const claim = m.claim(second);
    const confirm = () => confirmClaim(staff, { memberId: m.memberId, code: c.code });
    if (ok) {
      await expect(claim).resolves.toBeTruthy();
      await expect(confirm()).resolves.toMatchObject({ claimId: c.claimId });
    } else {
      expect((await appError(() => claim)).message).toBe(CLAIM_MESSAGES.shopPaused);
      expect((await appError(confirm)).code).toBe("PLAN_RESTRICTED");
    }
  });
});

describe("[P3-06] codes and confirming", () => {
  async function world(over: Partial<typeof offers.$inferInsert> = {}) {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id, over);
    const [m, staff] = await Promise.all([member(shop.id), team(shop.id)]);
    const c = await m.claim(offerId);
    const confirm = (code = c.code, by = staff) => confirmClaim(by, { memberId: m.memberId, code });
    return { shop, offerId, m, staff, c, confirm };
  }

  it("[P3-06] a confirm marks code and claim, tells the customer and leaves an audit row", async () => {
    const w = await world();
    expect(await w.confirm()).toEqual({
      claimId: w.c.claimId,
      title: "Free cookie",
      ageRestricted: false,
    });
    const [claim] = await db().select().from(offerClaims).where(eq(offerClaims.id, w.c.claimId));
    expect(claim?.confirmedBy).toBe(w.staff.userId);
    const notices = await db()
      .select({ type: notifications.type })
      .from(notifications)
      .where(eq(notifications.userId, w.m.userId));
    expect(notices.map((n) => n.type)).toContain("offer_claim_confirmed");
    const log = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, w.offerId), eq(auditLogs.action, "offer.claim_confirmed")));
    expect(log).toHaveLength(1);
    expect((await appError(() => w.m.show(w.c.claimId))).message).toBe(
      CLAIM_MESSAGES.alreadyConfirmed,
    );
  });

  it("[P3-06] an offer that turned 18+ after the claim still confirms, and tells the team to check ID", async () => {
    const w = await world();
    await setOffer(w.offerId, { ageRestricted: true });
    expect(await w.confirm()).toMatchObject({ ageRestricted: true });
  });

  it("[P3-06] of two parallel confirms one wins; the other reads Already confirmed", async () => {
    const w = await world();
    const other = await team(w.shop.id, "owner");
    const out = await Promise.allSettled([w.confirm(), w.confirm(w.c.code, other)]);
    expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = out.find((r) => r.status === "rejected");
    expect((lost?.reason as AppError).message).toBe(CLAIM_MESSAGES.alreadyConfirmed);
  });

  it("[P3-06] Show code replaces the code; the old one says so", async () => {
    const w = await world();
    const fresh = await w.m.show(w.c.claimId);
    expect((await appError(() => w.confirm())).message).toBe(CLAIM_MESSAGES.replaced);
    await expect(w.confirm(fresh.code)).resolves.toBeTruthy();
  });

  it("[P3-06] a wrong code, an unknown member and another member's code read the same", async () => {
    const w = await world();
    const stranger = await member(w.shop.id);
    for (const input of [
      { memberId: w.m.memberId, code: WRONG },
      { memberId: "222222", code: w.c.code },
      { memberId: stranger.memberId, code: w.c.code },
      { memberId: "??", code: w.c.code },
    ]) {
      const by = await team(w.shop.id);
      const err = await appError(() => confirmClaim(by, input));
      expect([err.code, err.message]).toEqual(["NOT_FOUND", CLAIM_MESSAGES.notRecognised]);
    }
  });

  it("[P3-06] a reward confirm never matches a claim code", async () => {
    const w = await world();
    expect((await appError(() => confirmRedemption(w.staff, w.c.code))).code).toBe("NOT_FOUND");
    await expect(w.confirm()).resolves.toBeTruthy();
  });

  it("[P3-06] expired, ended early and removed offers are refused in words", async () => {
    const past = await world();
    await setOffer(past.offerId, { endsAt: new Date(Date.now() - 1000) });
    expect((await appError(() => past.confirm())).message).toBe(CLAIM_MESSAGES.expired);
    const ended = await world();
    await setOffer(ended.offerId, { status: "ended", endedAt: new Date() });
    expect((await appError(() => ended.confirm())).message).toBe(CLAIM_MESSAGES.expired);
    const removed = await world();
    await setOffer(removed.offerId, { status: "removed", removedAt: new Date() });
    expect((await appError(() => removed.confirm())).message).toBe(CLAIM_MESSAGES.gone);
    expect((await appError(() => removed.m.show(removed.c.claimId))).message).toBe(
      CLAIM_MESSAGES.gone,
    );
  });

  it("[P3-06] an offer edited after the claim still confirms, past its old end too", async () => {
    const w = await world({ endsAt: new Date(Date.now() + HOUR) });
    await setOffer(w.offerId, { title: "Free brownie", endsAt: new Date(Date.now() + 9 * HOUR) });
    await db()
      .update(redemptionCodes)
      .set({ createdAt: new Date(Date.now() - 2 * HOUR), expiresAt: new Date(Date.now() - HOUR) })
      .where(eq(redemptionCodes.id, w.c.codeId));
    expect(await w.confirm()).toMatchObject({ title: "Free brownie" });
  });

  it("[P3-06] nobody confirms their own claim", async () => {
    const w = await world();
    await makeStaff(w.shop.id, w.m.userId, "staff");
    const self = mintShopScope({ userId: w.m.userId, shopId: w.shop.id, role: "staff" });
    expect((await appError(() => w.confirm(w.c.code, self))).message).toBe(CLAIM_MESSAGES.ownClaim);
  });

  it("[P3-06] C-71: leaving voids the live claim code; after a rejoin Show code works, a new claim doesn't", async () => {
    const w = await world();
    await w.m.leave();
    const [code] = await db()
      .select()
      .from(redemptionCodes)
      .where(eq(redemptionCodes.id, w.c.codeId));
    expect([code?.status, code?.voidReason]).toEqual(["voided", "left"]);
    expect((await appError(() => w.confirm())).message).toBe(CLAIM_MESSAGES.notRecognised);
    expect((await appError(() => w.m.show(w.c.claimId))).message).toBe(CLAIM_MESSAGES.left);
    await db().update(memberships).set({ leftAt: null }).where(eq(memberships.userId, w.m.userId));
    expect((await appError(() => w.m.claim(w.offerId))).message).toBe(
      CLAIM_MESSAGES.alreadyClaimed,
    );
    await expect(w.confirm((await w.m.show(w.c.claimId)).code)).resolves.toBeTruthy();
  });

  it("[P3-06] the database refuses a private offer's claim before Accept", async () => {
    const shop = await makeShop({ status: "active" });
    const [m, stranger] = await Promise.all([member(shop.id), member(shop.id)]);
    const offerId = await makeOffer(shop.id, { audience: "private" });
    const [ms] = await db().select().from(memberships).where(eq(memberships.userId, m.userId));
    await db()
      .insert(privateOffers)
      .values({ offerId, shopId: shop.id, membershipId: ms?.id ?? "" });
    expect((await appError(() => stranger.claim(offerId))).message).toBe(CLAIM_MESSAGES.gone);
    const row = { offerId, shopId: shop.id, membershipId: ms?.id ?? "" };
    const direct = await transaction(m.scope, (tx) => insertOwnClaim(m.scope, row, tx)).catch(
      pgError,
    );
    expect(direct).toMatchObject({ code: PG.INSUFFICIENT_PRIVILEGE });
  });
});

describe("[P3-06] guessing (SECURITY §6; plan §2)", () => {
  it("[P3-06] with 200 live claim codes and 20 wrong codes, a correct confirm still works", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id);
    const members = [];
    for (let i = 0; i < 20; i++)
      members.push(...(await Promise.all(Array.from({ length: 10 }, () => member(shop.id)))));
    const codes = [];
    for (const m of members) codes.push(await m.claim(offerId));
    const crew = await Promise.all(Array.from({ length: 5 }, () => team(shop.id)));
    for (let i = 0; i < 20; i++) {
      const by = crew[i % 5];
      if (!by) throw new Error("no team member");
      const m = members[i];
      if (!m) throw new Error("no member");
      expect(
        (await appError(() => confirmClaim(by, { memberId: m.memberId, code: WRONG }))).code,
      ).toBe("NOT_FOUND");
    }
    const [last, code] = [members[150], codes[150]];
    if (!last || !code) throw new Error("no claim");
    const by = await team(shop.id);
    await expect(
      confirmClaim(by, { memberId: last.memberId, code: code.code }),
    ).resolves.toMatchObject({ claimId: code.claimId });
  }, 60_000);

  it("[P3-06] redeem and claim attempts share one budget under 1 in 1,000,000, also after an extension", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    const offerIds = [];
    for (let i = 0; i < 10; i++) offerIds.push(await makeOffer(shop.id));
    for (const id of offerIds) await m.claim(id);
    for (const id of offerIds) await setOffer(id, { endsAt: new Date(Date.now() + 9 * 24 * HOUR) });
    const counter = await team(shop.id);
    const [ms] = await db().select().from(memberships).where(eq(memberships.userId, m.userId));
    const live = await countLiveClaimCodes(counter, ms?.id ?? "");
    expect(live).toBe(10);
    let spent = 0;
    let paused = false;
    for (let i = 0; i < 400 && !paused; i++) {
      const by = await team(shop.id);
      const claim = i % 2 === 0;
      const err = await appError(() =>
        claim
          ? confirmClaim(by, { memberId: m.memberId, code: WRONG })
          : confirmRedemption(by, WRONG),
      );
      if (err.code === "RATE_LIMITED") paused = true;
      else spent += attemptWeight(claim ? live : 0);
    }
    expect(paused).toBe(true);
    expect(spent).toBeLessThanOrEqual(REDEEM.shopGuessBudget);
    expect(guessChance(spent)).toBeLessThan(1e-6);
  }, 60_000);

  describe("[P3-06] Redis down", () => {
    afterEach(() => vi.restoreAllMocks());

    it("[P3-06] claim and confirm answer 503 with a retry time, and nothing is written", async () => {
      const shop = await makeShop({ status: "active" });
      const offerId = await makeOffer(shop.id);
      const [m, staff] = await Promise.all([member(shop.id), team(shop.id)]);
      // Both connections are down: guards on `limiter`, the shared limiter on `ratelimit` (P2-16 F2).
      for (const redis of [limiterRedis(), ratelimitRedis()])
        vi.spyOn(redis, "eval").mockRejectedValue(new Error("redis down"));
      const direct = await appError(() =>
        confirmClaim(staff, { memberId: m.memberId, code: WRONG }),
      );
      expect([direct.code, direct.retryAfterSec]).toEqual(["UNAVAILABLE", 60]);
      const claim = await runAsPrincipal(await signedIn(m.userId), () =>
        claimOfferAction({ offerId }),
      );
      expect(claim).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
      const confirm = await runAsPrincipal(await signedIn(staff.userId), () =>
        confirmClaimAction({ shopId: shop.id, memberId: m.memberId, code: WRONG }),
      );
      expect(confirm).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
      expect(await claimedCount(offerId)).toBe(0);
    });
  });
});

describe("[P3-06] admin removal", () => {
  async function admin(role: "owner" | "moderator" | "support") {
    const u = await makeUser();
    await db().insert(adminMembers).values({ userId: u.id, role });
    return mintAdminScope({ userId: u.id, role });
  }
  const reason = "The price shown isn't the price charged.";

  it.each(["owner", "moderator"] as const)(
    "[P3-06] an admin %s removes an offer: owners told with ids only, audited, once",
    async (role) => {
      const shop = await makeShop({ status: "active" });
      const [owner, scope] = await Promise.all([team(shop.id, "owner"), admin(role)]);
      const offerId = await makeOffer(shop.id);
      const listed = async () => (await readRemovableOffers(scope, shop.shopCode)).map((o) => o.id);
      expect(await listed()).toEqual([offerId]);
      const remove = (r = reason) =>
        transaction(scope, (tx) => removeOffer(scope, { offerId, reason: r, ip: "local" }, tx));
      expect((await appError(() => remove("too short"))).code).toBe("VALIDATION");
      await remove();
      const [row] = await db().select().from(offers).where(eq(offers.id, offerId));
      expect([row?.status, row?.removedReason]).toEqual(["removed", reason]);
      const notices = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.userId, owner.userId));
      expect(notices.map((n) => [n.type, n.payload])).toEqual([
        ["offer_removed", { shopId: shop.id, offerId }],
      ]);
      const log = await db()
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityId, offerId), eq(auditLogs.action, "offer.removed")));
      expect(log).toHaveLength(1);
      expect(JSON.stringify(log[0]?.meta)).not.toContain(reason);
      expect(await listed()).toEqual([]);
      expect((await appError(() => remove())).code).toBe("NOT_FOUND");
    },
  );

  it("[P3-06] support can't remove an offer", async () => {
    const shop = await makeShop({ status: "active" });
    const [scope, offerId] = await Promise.all([admin("support"), makeOffer(shop.id)]);
    const err = await appError(() =>
      transaction(scope, (tx) => removeOffer(scope, { offerId, reason, ip: "local" }, tx)),
    );
    expect(err.code).toBe("FORBIDDEN");
    expect((await appError(() => readRemovableOffers(scope, null))).code).toBe("FORBIDDEN");
  });
});
