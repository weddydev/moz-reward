import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { offers, privateOffers, savedOffers, shops } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { leaveShop } from "@/server/services/membership";
import { claimOffer } from "@/server/services/offer-claims";
import { loadClaimPanel, loadMyOffers } from "@/server/services/own-offers";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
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
      memberId: m.memberId,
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
});
