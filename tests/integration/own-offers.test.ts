import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { formatMemberId } from "@/lib/code-format";
import { analyticsWindow } from "@/lib/dashboard/analytics";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { offerClaims, offers, privateOffers, savedOffers, shops } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { readDailyTotals } from "@/server/repos/dashboard";
import { loadAnalytics } from "@/server/services/analytics";
import { leaveShop } from "@/server/services/membership";
import { claimOffer } from "@/server/services/offer-claims";
import { loadClaimPanel, loadMyOffers, loadOwnPrivateOffer } from "@/server/services/own-offers";
import { skipPrivateOffer } from "@/server/services/private-offers";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-06 step E: what a customer sees of their own claims, saved and private offers. */
async function customer(shopId?: string) {
  const u = await makeUser();
  const { memberId } = await makeCustomerProfile(u.id);
  const membership = shopId ? await makeMembership(u.id, shopId) : null;
  const scope = mintCustomerScope({ userId: u.id });
  return {
    userId: u.id,
    memberId,
    membershipId: membership?.id ?? "",
    scope,
    claim: (offerId: string) => transaction(scope, (tx) => claimOffer(scope, offerId, tx)),
    step: async (offerId: string) => (await loadClaimPanel(scope, offerId))?.step.kind,
  };
}

describe("[P3-06] the offer page's claim step", () => {
  it("[P3-06] join, claim, show, all claimed and paused, from the database's facts", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await makeOffer(shop.id, { stockLimit: 1 });
    const m = await customer(shop.id);
    const other = await customer(shop.id);
    const visitor = await customer();
    expect(await visitor.step(offerId)).toBe("join");
    expect(await m.step(offerId)).toBe("claim");
    const { claimId } = await m.claim(offerId);
    expect(await loadClaimPanel(m.scope, offerId)).toEqual({
      step: { kind: "show", claimId },
      memberId: formatMemberId(m.memberId),
    });
    expect(await other.step(offerId)).toBe("all-claimed");
    expect(await visitor.step(offerId)).toBe("all-claimed");
    await db().update(shops).set({ status: "suspended" }).where(eq(shops.id, shop.id));
    expect(await m.step(offerId)).toBe("paused");
  });
});

describe("[P3-06] Saved offers page", () => {
  it("[P3-06] lists claims with their state; a removed one keeps its shop but not its title", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await customer(shop.id);
    const kept = await makeOffer(shop.id);
    const gone = await makeOffer(shop.id);
    await m.claim(kept);
    await m.claim(gone);
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: new Date(), removedReason: "Misleading price shown" })
      .where(eq(offers.id, gone));
    const { claims } = await loadMyOffers(m.scope);
    const state = new Map(claims.map((c) => [c.offerId, [c.state, c.offer === null]]));
    expect(state).toEqual(
      new Map([
        [kept, ["ready", false]],
        [gone, ["gone", true]],
      ]),
    );
    await transaction(m.scope, (tx) => leaveShop(m.scope, shop.id, tx));
    const after = (await loadMyOffers(m.scope)).claims.find((c) => c.offerId === kept);
    expect(after?.state).toBe("left");
    const stranger = await customer(shop.id);
    expect((await loadMyOffers(stranger.scope)).claims).toEqual([]);
  });

  it("[P3-06] saved offers: running ones only, the soonest to end first, only your own", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await customer();
    const hour = 3_600_000;
    const at = (h: number) => new Date(Date.now() + h * hour);
    const late = await makeOffer(shop.id, { endsAt: at(72) });
    const soon = await makeOffer(shop.id, { endsAt: at(48) });
    const unsaved = await makeOffer(shop.id, { endsAt: at(48) });
    await db()
      .insert(savedOffers)
      .values([late, soon].map((offerId) => ({ userId: m.userId, offerId })));
    const ids = async (now?: Date) => (await loadMyOffers(m.scope, now)).saved.map((c) => c.id);
    expect(await ids()).toEqual([soon, late]);
    expect(await ids(at(50))).toEqual([late]);
    expect(await ids()).not.toContain(unsaved);
    const stranger = await customer();
    expect((await loadMyOffers(stranger.scope)).saved).toEqual([]);
  });

  it("[P3-06] private offers wait only for their recipient, until answered or over", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await customer(shop.id);
    const other = await customer(shop.id);
    const offerId = await makeOffer(shop.id, { audience: "private", bannerUploadId: null });
    await db()
      .insert(privateOffers)
      .values({ offerId, membershipId: m.membershipId, shopId: shop.id });
    const waiting = async (c: typeof m, now?: Date) =>
      (await loadMyOffers(c.scope, now)).privateOffers.map((o) => o.offerId);
    expect(await waiting(m)).toEqual([offerId]);
    expect(await waiting(other)).toEqual([]);
    expect(await waiting(m, new Date(Date.now() + 60 * 86_400_000))).toEqual([]);
    await m.claim(offerId);
    expect(await waiting(m)).toEqual([]);
    expect((await loadMyOffers(m.scope)).claims.map((c) => c.state)).toEqual(["ready"]);
  });

  it("[P3-06] a private offer's own page (fix-qa-1212 Owner 2): its recipient gets Accept until answered, Show code once accepted; nobody else, never after Skip or its end", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await customer(shop.id);
    const other = await customer(shop.id);
    const stranger = await customer();
    const offerId = await makeOffer(shop.id, { audience: "private", bannerUploadId: null });
    await db()
      .insert(privateOffers)
      .values({ offerId, membershipId: m.membershipId, shopId: shop.id });
    const mine = await loadOwnPrivateOffer(m.scope, offerId);
    expect(mine).toMatchObject({
      offer: { offerId, shopName: shop.name },
      step: { kind: "claim" },
      memberId: formatMemberId(m.memberId),
    });
    expect(await loadOwnPrivateOffer(other.scope, offerId)).toBeNull();
    expect(await loadOwnPrivateOffer(stranger.scope, offerId)).toBeNull();
    expect(
      await loadOwnPrivateOffer(m.scope, offerId, new Date(Date.now() + 60 * 86_400_000)),
    ).toBeNull();
    const { claimId } = await m.claim(offerId);
    expect((await loadOwnPrivateOffer(m.scope, offerId))?.step).toEqual({ kind: "show", claimId });

    const second = await makeOffer(shop.id, { audience: "private", bannerUploadId: null });
    await db()
      .insert(privateOffers)
      .values({ offerId: second, membershipId: m.membershipId, shopId: shop.id });
    await transaction(m.scope, (tx) => skipPrivateOffer(m.scope, second, tx));
    expect(await loadOwnPrivateOffer(m.scope, second)).toBeNull();
    // A public offer is never answered here (its own page reads the feed).
    const open = await makeOffer(shop.id);
    expect(await loadOwnPrivateOffer(m.scope, open)).toBeNull();
  });

  it("[P3-13] Just for you follows the shop's state: a restricted shop's offer stays, a suspended or closed one's goes", async () => {
    for (const [status, shown] of [
      ["restricted", true],
      ["grace", true],
      ["suspended", false],
      ["closed", false],
    ] as const) {
      const shop = await makeShop({ status: "active" });
      const m = await customer(shop.id);
      const offerId = await makeOffer(shop.id, { audience: "private", bannerUploadId: null });
      await db()
        .insert(privateOffers)
        .values({ offerId, membershipId: m.membershipId, shopId: shop.id });
      await db().update(shops).set({ status }).where(eq(shops.id, shop.id));
      const waiting = (await loadMyOffers(m.scope)).privateOffers.map((o) => o.offerId);
      expect(waiting, status).toEqual(shown ? [offerId] : []);
    }
  });
});

describe("[P3-06] claims made, for the shop", () => {
  it("[P3-06] the Overview and Analytics count each UK day's claims, never another shop's", async () => {
    const shop = await makeShop({ status: "active" });
    const other = await makeShop({ status: "active" });
    const [offerId, otherOffer] = [await makeOffer(shop.id), await makeOffer(other.id)];
    const now = new Date();
    for (const days of [0, 0, 1]) {
      const { claimId } = await (await customer(shop.id)).claim(offerId);
      await db()
        .update(offerClaims)
        .set({ createdAt: new Date(now.getTime() - days * 86_400_000) })
        .where(eq(offerClaims.id, claimId));
    }
    await (await customer(other.id)).claim(otherOffer);
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const { from, to } = analyticsWindow(now, 7);
    const totals = await readDailyTotals(scope, { from, to });
    expect([...totals.values()].map((t) => t.claims).sort()).toEqual([1, 2]);
    const report = await loadAnalytics(scope, 7, now);
    expect(report.days.slice(-2).map((d) => d.claims)).toEqual([1, 2]);
    expect(report.summary.claims).toBe(3);
  });
});
