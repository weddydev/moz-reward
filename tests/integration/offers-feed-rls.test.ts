import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { londonMonthStart } from "@/lib/time";
import { mintCustomerScope, mintShopScope, publicScope, type Scope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { featuredSlots, offers, savedOffers, topSpenderSnapshots } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-05 step B (plan docs/phases/P3-05-plan.md §1–2): the database's own wall on offers for visitors and customers.
 * No app filter in any query here: only RLS and the definers decide what comes back.
 */

const VISITOR = publicScope("offers feed RLS test");
const NOW = new Date();
const DAY = 86_400_000;
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function customer(adult = false): Promise<{ id: string; scope: Scope }> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? NOW : null,
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const seen = async (scope: Scope, ids: Record<string, string>): Promise<string[]> => {
  const rows = await withScope(scope, (q) => q.execute<{ id: string }>(sql`SELECT id FROM offers`));
  const got = new Set([...rows].map((r) => r.id));
  return Object.entries(ids)
    .filter(([, id]) => got.has(id))
    .map(([name]) => name)
    .sort();
};

describe("[P3-05] RLS: who can read an offer", () => {
  let shopId: string;
  let ids: Record<string, string>;

  beforeAll(async () => {
    shopId = (await makeShop()).id;
    ids = {
      all: await makeOffer(shopId),
      adult: await makeOffer(shopId, { ageRestricted: true }),
      members: await makeOffer(shopId, { audience: "members" }),
      segment: await makeOffer(shopId, { audience: "segment", audienceSegment: "new" }),
      membersAdult: await makeOffer(shopId, { audience: "members", ageRestricted: true }),
      draft: await makeOffer(shopId, { status: "draft" }),
    };
    const ended = await makeOffer(shopId);
    await db().update(offers).set({ status: "ended", endedAt: NOW }).where(eq(offers.id, ended));
    const removed = await makeOffer(shopId);
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: NOW, removedReason: "policy" })
      .where(eq(offers.id, removed));
    ids = { ...ids, ended, removed };
  });

  it("[P3-05] a visitor reads only live offers for everyone that aren't 18+", async () => {
    expect(await seen(VISITOR, ids)).toEqual(["all"]);
  });

  it("[P3-05] a customer who isn't a member reads the same, plus 18+ once adult-confirmed", async () => {
    expect(await seen((await customer()).scope, ids)).toEqual(["all"]);
    expect(await seen((await customer(true)).scope, ids)).toEqual(["adult", "all"]);
  });

  it("[P3-05] an active member also reads members and segment offers; 18+ still needs the confirmation", async () => {
    const plain = await customer();
    await makeMembership(plain.id, shopId);
    expect(await seen(plain.scope, ids)).toEqual(["all", "members", "segment"]);
    const adult = await customer(true);
    await makeMembership(adult.id, shopId);
    expect(await seen(adult.scope, ids)).toEqual([
      "adult",
      "all",
      "members",
      "membersAdult",
      "segment",
    ]);
  });

  it("[P3-05] a member who left, and a member of another shop, read no members or segment offers", async () => {
    const left = await customer();
    await makeMembership(left.id, shopId, { joinedAt: ago(9), leftAt: ago(1) });
    expect(await seen(left.scope, ids)).toEqual(["all"]);
    const other = await customer();
    await makeMembership(other.id, (await makeShop()).id);
    expect(await seen(other.scope, ids)).toEqual(["all"]);
  });

  it("[P3-14] banner variants come for exactly the offers the caller can read (audience and 18+, P3-B close L152)", async () => {
    const banners = async (scope: Scope): Promise<string[]> => {
      const rows = await withScope(scope, (q) =>
        q.execute<{ offer_id: string }>(
          sql`SELECT offer_id FROM public.offer_banner_variants(${sql.param(Object.values(ids))}::uuid[])`,
        ),
      );
      const got = new Set([...rows].map((r) => r.offer_id));
      return Object.entries(ids)
        .filter(([, id]) => got.has(id))
        .map(([name]) => name)
        .sort();
    };
    const member = async (adult: boolean, over: Parameters<typeof makeMembership>[2] = {}) => {
      const c = await customer(adult);
      await makeMembership(c.id, shopId, over);
      return c.scope;
    };
    const otherShopMember = await customer(true);
    await makeMembership(otherShopMember.id, (await makeShop()).id);
    const callers: Record<string, Scope> = {
      visitor: VISITOR,
      customer: (await customer()).scope,
      adult: (await customer(true)).scope,
      member: await member(false),
      adultMember: await member(true),
      left: await member(true, { joinedAt: ago(9), leftAt: ago(1) }),
      otherShopMember: otherShopMember.scope,
    };
    for (const [who, scope] of Object.entries(callers))
      expect(await banners(scope), who).toEqual(await seen(scope, ids));
  });

  it("[P3-05] another shop's team reads none of them", async () => {
    const shop = await makeShop();
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "owner");
    const scope = mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
    expect(await seen(scope, ids)).toEqual([]);
  });
});

describe("[P3-05] customer_segment_offers: the caller's own segments now", () => {
  const segmentsOf = async (scope: Scope, ids: Record<string, string>): Promise<string[]> => {
    const rows = await withScope(scope, (q) =>
      q.execute<{ offer_id: string }>(
        sql`SELECT offer_id FROM public.customer_segment_offers(
              ${NOW.toISOString()}::timestamptz, ${londonMonthStart(NOW).toISOString()}::timestamptz)`,
      ),
    );
    const got = new Set([...rows].map((r) => r.offer_id));
    return Object.keys(ids)
      .filter((k) => got.has(ids[k] ?? ""))
      .sort();
  };

  it("[P3-05] lapsed, new and close follow the Customers page's rules; other shops' offers never appear", async () => {
    const shop = await makeShop();
    await makeProgramme(shop.id, 1_000);
    const ids: Record<string, string> = {};
    for (const s of ["lapsed", "close", "new"] as const) {
      ids[s] = await makeOffer(shop.id, { audience: "segment", audienceSegment: s });
    }
    const elsewhere = await makeShop();
    ids.elsewhere = await makeOffer(elsewhere.id, { audience: "segment", audienceSegment: "new" });

    const lapsed = await customer();
    await makeMembership(lapsed.id, shop.id, { joinedAt: ago(90), lastVisitAt: ago(31) });
    expect(await segmentsOf(lapsed.scope, ids)).toEqual(["lapsed"]);

    const fresh = await customer();
    await makeMembership(fresh.id, shop.id, { joinedAt: NOW });
    expect(await segmentsOf(fresh.scope, ids)).toEqual(["new"]);

    const close = await customer();
    await makeMembership(close.id, shop.id, {
      joinedAt: ago(90),
      lastVisitAt: ago(2),
      progressGold: 750,
    });
    expect(await segmentsOf(close.scope, ids)).toEqual(["close"]);

    const stranger = await customer();
    expect(await segmentsOf(stranger.scope, ids)).toEqual([]);
  });

  it("[P3-05] top follows the nightly snapshot: in it, the offer shows; out of it, it doesn't", async () => {
    const shop = await makeShop();
    const ids = { top: await makeOffer(shop.id, { audience: "segment", audienceSegment: "top" }) };
    const inside = await customer();
    const m = await makeMembership(inside.id, shop.id, { joinedAt: ago(90) });
    const outside = await customer();
    await makeMembership(outside.id, shop.id, { joinedAt: ago(90) });
    await db()
      .insert(topSpenderSnapshots)
      .values({ shopId: shop.id, asOf: ago(0.1), membershipIds: [m.id] });
    expect(await segmentsOf(inside.scope, ids)).toEqual(["top"]);
    expect(await segmentsOf(outside.scope, ids)).toEqual([]);
  });

  it("[P3-05] visitors and shop teams are refused", async () => {
    expect(await pgCode(() => segmentsOf(VISITOR, {}))).toBe("42501");
    const shop = await makeShop();
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "owner");
    const team = mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => segmentsOf(team, {}))).toBe("42501");
  });
});

describe("[P3-05] banners, featured slots, saved offers", () => {
  it("[P3-05] banner variants come only for live offers, at most 60 ids, never to a shop scope", async () => {
    const shop = await makeShop();
    const live = await makeOffer(shop.id);
    const draft = await makeOffer(shop.id, { status: "draft" });
    const read = (scope: Scope, list: string[]) =>
      withScope(scope, (q) =>
        q.execute<{ offer_id: string; variants: unknown[] }>(
          sql`SELECT * FROM public.offer_banner_variants(${sql.param(list)}::uuid[])`,
        ),
      );
    const rows = [...(await read(VISITOR, [live, draft]))];
    expect(rows.map((r) => r.offer_id)).toEqual([live]);
    expect(rows[0]?.variants).toHaveLength(1);
    expect(
      await pgCode(() =>
        read(
          VISITOR,
          Array.from({ length: 61 }, () => newId()),
        ),
      ),
    ).toBe("22023");
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "owner");
    const team = mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => read(team, [live]))).toBe("42501");
    // The uploads table itself stays closed to visitors.
    const raw = await withScope(VISITOR, (q) => q.execute(sql`SELECT id FROM uploads`));
    expect([...raw]).toHaveLength(0);
  });

  it("[P3-05] featured slots: visitors read running slots only through the definer (never payments), no web writes", async () => {
    const shop = await makeShop();
    const window = { startsAt: ago(1), endsAt: new Date(NOW.getTime() + DAY) };
    const on = newId();
    const off = newId();
    // 0091's guard: the table holds at most 3 slots at an instant (earlier files' rows go), a slot is booked uncancelled
    // and one shop holds one live slot at a time, so the cancelled one is booked and cancelled first.
    await db().delete(featuredSlots);
    await db()
      .insert(featuredSlots)
      .values({ id: off, shopId: shop.id, ...window });
    await db().update(featuredSlots).set({ cancelledAt: NOW }).where(eq(featuredSlots.id, off));
    await db()
      .insert(featuredSlots)
      .values({ id: on, shopId: shop.id, ...window });
    const viaDefiner = (scope: Scope) =>
      withScope(scope, (q) =>
        q.execute<{ slot_id: string }>(
          sql`SELECT slot_id FROM public.offer_feed_featured(${NOW.toISOString()}::timestamptz, 10)`,
        ),
      );
    for (const who of [VISITOR, (await customer()).scope]) {
      const listed = [...(await viaDefiner(who))].map((r) => r.slot_id);
      expect(listed).toEqual([on]);
      // P3-13: no slot row (and so no payment column) is readable directly.
      const direct = await withScope(who, (q) =>
        q.select({ id: featuredSlots.id }).from(featuredSlots),
      );
      expect(direct).toEqual([]);
    }
    const staff = mintShopScope({ userId: newId(), shopId: shop.id, role: "owner" });
    expect(await pgCode(() => viaDefiner(staff))).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(VISITOR, (q) => q.insert(featuredSlots).values({ shopId: shop.id, ...window })),
      ),
    ).toBe("42501");
  });

  it("[P3-05] saved offers: own rows only, and only an offer the caller can read", async () => {
    const shop = await makeShop();
    const open = await makeOffer(shop.id);
    const membersOnly = await makeOffer(shop.id, { audience: "members" });
    const a = await customer();
    const b = await customer();
    const save = (who: { scope: Scope }, userId: string, offerId: string) =>
      pgCode(() => withScope(who.scope, (q) => q.insert(savedOffers).values({ userId, offerId })));
    expect(await save(a, a.id, open)).toBeUndefined();
    expect(await save(a, a.id, membersOnly)).toBe("42501");
    expect(await save(b, a.id, open)).toBe("42501");

    const list = (who: { scope: Scope }) =>
      withScope(who.scope, (q) => q.select().from(savedOffers));
    expect(await list(a)).toHaveLength(1);
    expect(await list(b)).toHaveLength(0);
    await withScope(b.scope, (q) => q.delete(savedOffers).where(eq(savedOffers.offerId, open)));
    expect(await list(a)).toHaveLength(1);
    await withScope(a.scope, (q) => q.delete(savedOffers).where(eq(savedOffers.offerId, open)));
    expect(await list(a)).toHaveLength(0);
  });
});
