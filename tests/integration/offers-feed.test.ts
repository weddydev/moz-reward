import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type CountryCode, COUNTRY_CODES } from "@/lib/countries";
import { FEED_PAGE_SIZE, type OfferCard } from "@/lib/offers/feed";
import { dropEndsAt } from "@/lib/offers/rules";
import { mintCustomerScope } from "@/server/authz/scope";
import { cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import { featuredSlots, offers, savedOffers, shops } from "@/server/db/schema";
import { env } from "@/server/env";
import { lookupPostcodePrivately } from "@/server/integrations/postcodes";
import { cacheUrl } from "@/server/jobs/connection";
import { log } from "@/server/log";
import { listOwnCountries } from "@/server/repos/memberships";
import {
  loadDrops,
  loadFeatured,
  loadFeed,
  loadNearMe,
  loadOfferDetail,
  loadSavedIds,
  loadShopOffers,
  loadTodaysOffer,
  saveOffer,
  type Viewer,
} from "@/server/services/offers-feed";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeUser,
  setShopStatus,
} from "@/server/testing/factories";
import { scanKeys } from "../support/redis-keys";

/**
 * P3-05 (plan docs/phases/P3-05-plan.md §1, §3–4, §7): the feed service with an injected clock. The clock sits in
 * 2031 so other suites' offers never run at the same time.
 */
const T = new Date("2031-05-12T10:00:00Z");
const MIN = 60_000;
const DAY = 86_400_000;
const at = (ms: number): Date => new Date(T.getTime() + ms);
const ALL = { search: null, category: null, after: null, countries: COUNTRY_CODES } as const;

const live = (shopId: string, over: Partial<typeof offers.$inferInsert> = {}): Promise<string> =>
  makeOffer(shopId, { startsAt: at(-DAY), endsAt: at(5 * DAY), ...over });

const idsOf = (cards: readonly OfferCard[]): string[] => cards.map((c) => c.id);

async function customer(
  opts: { adult?: boolean; memberOf?: string } = {},
): Promise<Exclude<Viewer, null>> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: opts.adult ?? false,
    adultConfirmedAt: opts.adult ? T : null,
  });
  if (opts.memberOf) await makeMembership(u.id, opts.memberOf);
  return mintCustomerScope({ userId: u.id });
}

beforeEach(async () => {
  await db().delete(featuredSlots);
  await db().execute(sql`DELETE FROM offers WHERE starts_at > '2031-01-01'`);
  await bumpOffersFeed();
});

describe("[P3-05] only running offers, also from the cache", () => {
  it("[P3-05] scheduled, ended, removed and expired offers never show; a cached page is re-checked at render", async () => {
    const shop = await makeShop();
    const shown = await live(shop.id, { endsAt: at(MIN) });
    await live(shop.id, { startsAt: at(MIN), endsAt: at(DAY) });
    await live(shop.id, { endsAt: T });
    const ended = await live(shop.id);
    await db().update(offers).set({ status: "ended", endedAt: T }).where(eq(offers.id, ended));
    const removed = await live(shop.id);
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: T, removedReason: "policy" })
      .where(eq(offers.id, removed));
    expect(idsOf((await loadFeed(null, ALL, T)).cards)).toEqual([shown]);
    // Warm cache, later clock: the stored card has ended.
    expect((await loadFeed(null, ALL, at(MIN))).cards).toEqual([]);
    expect(await loadOfferDetail(null, shown, at(MIN))).toBeNull();
    expect(await loadOfferDetail(null, removed, T)).toBeNull();
  });

  it("[P3-05] the anonymous page is cached until an offer change; then the next read is fresh", async () => {
    const shop = await makeShop();
    const first = await live(shop.id);
    expect(idsOf((await loadFeed(null, ALL, T)).cards)).toEqual([first]);
    await vi.waitFor(async () => {
      expect(
        (await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}cache:offers-feed:v4:*`)).length,
      ).toBeGreaterThan(0);
    });
    await db().update(offers).set({ status: "ended", endedAt: T }).where(eq(offers.id, first));
    expect(idsOf((await loadFeed(null, ALL, T)).cards)).toEqual([first]);
    await bumpOffersFeed();
    expect((await loadFeed(null, ALL, T)).cards).toEqual([]);
  });

  it("[P3-05] redis-cache down: the feed reads the database", async () => {
    const shop = await makeShop();
    const id = await live(shop.id);
    const get = vi.spyOn(cacheRedis(), "get").mockRejectedValue(new Error("redis down"));
    expect(idsOf((await loadFeed(null, ALL, T)).cards)).toEqual([id]);
    get.mockRestore();
  });
});

describe("[P3-05] pages, search, categories", () => {
  it("[P3-05] pages have no gaps or duplicates when new offers arrive in between", async () => {
    const shop = await makeShop();
    const made: string[] = [];
    for (let i = 0; i < FEED_PAGE_SIZE + 3; i++) {
      // Pairs share a start, so the id tie-break is used too.
      made.push(await live(shop.id, { startsAt: at(-DAY + Math.floor(i / 2) * MIN) }));
    }
    const viewer = await customer();
    const one = await loadFeed(viewer, ALL, T);
    expect(one.cards).toHaveLength(FEED_PAGE_SIZE);
    const late = await live(shop.id, { startsAt: at(-MIN) });
    const two = await loadFeed(viewer, { ...ALL, after: one.next }, T);
    expect(two.next).toBeNull();
    const all = [...idsOf(one.cards), ...idsOf(two.cards)];
    expect(all).not.toContain(late);
    expect([...all].sort()).toEqual([...made].sort());
  });

  it("[P3-05] search finds title, shop name and trading name, and treats % and _ as text", async () => {
    const a = await makeShop({ name: "Zebra Roasters" });
    const b = await makeShop({ name: "Plain Ltd", tradingName: "Quokka Kitchen" });
    const byShop = await live(a.id, { title: "100% off" });
    const byTrading = await live(b.id, { title: "Any pie" });
    const find = async (search: string) =>
      idsOf((await loadFeed(null, { ...ALL, search }, T)).cards).sort();
    expect(await find("zebra")).toEqual([byShop]);
    expect(await find("QUOKKA")).toEqual([byTrading]);
    expect(await find("pie")).toEqual([byTrading]);
    expect(await find("%")).toEqual([byShop]);
    expect(await find("_")).toEqual([]);
  });

  it("[P3-05] a category chip filters; Other takes unknown keys", async () => {
    const cafe = await live((await makeShop({ category: "bakery" })).id);
    const odd = await live((await makeShop({ category: "vape-emporium" })).id);
    const of = async (category: "cafes" | "other" | "pubs") =>
      idsOf((await loadFeed(null, { ...ALL, category }, T)).cards);
    expect(await of("cafes")).toEqual([cafe]);
    expect(await of("other")).toEqual([odd]);
    expect(await of("pubs")).toEqual([]);
  });
});

describe("[P3-05] who sees what, on every surface", () => {
  const surfaces = async (viewer: Viewer, shopId: string, id: string) => ({
    feed: idsOf((await loadFeed(viewer, ALL, T)).cards).includes(id),
    search: idsOf((await loadFeed(viewer, { ...ALL, search: "cookie" }, T)).cards).includes(id),
    drops: idsOf(await loadDrops(viewer, COUNTRY_CODES, T)).includes(id),
    featured: idsOf(await loadFeatured(viewer, COUNTRY_CODES, T)).includes(id),
    near: idsOf((await loadNearMe(viewer, { lat: 51.5, lng: -0.1 }, ALL, T)).cards).includes(id),
    detail: (await loadOfferDetail(viewer, id, T)) !== null,
    // P3-13: the offer page's Featured label (the shop is in a running slot).
    label: (await loadOfferDetail(viewer, id, T))?.featured === true,
    shop: idsOf(await loadShopOffers(viewer, shopId, T)).includes(id),
  });
  const all = (v: boolean) => ({
    feed: v,
    search: v,
    drops: v,
    featured: v,
    near: v,
    detail: v,
    label: v,
    shop: v,
  });
  /** A Daily Drop today in a featured shop at the near-me point: it can show on all seven surfaces. */
  async function everywhere(over: Partial<typeof offers.$inferInsert> = {}) {
    const shop = await makeShop({ location: { lat: 51.5, lng: -0.1 } });
    await db()
      .insert(featuredSlots)
      .values({ shopId: shop.id, startsAt: at(-DAY), endsAt: at(DAY) });
    const startsAt = at(-60 * MIN);
    const id = await makeOffer(shop.id, {
      kind: "daily_drop",
      startsAt,
      endsAt: dropEndsAt(startsAt),
      ...over,
    });
    await bumpOffersFeed();
    return { shopId: shop.id, id };
  }

  it("[P3-05] 18+: never for a visitor or an unconfirmed customer; shown to a confirmed one", async () => {
    const { shopId, id } = await everywhere({ ageRestricted: true });
    expect(await surfaces(null, shopId, id)).toEqual(all(false));
    expect(await surfaces(await customer(), shopId, id)).toEqual(all(false));
    expect(await surfaces(await customer({ adult: true }), shopId, id)).toEqual(all(true));
  });

  it("[P3-05] members-only: members see it, others and visitors don't", async () => {
    const { shopId, id } = await everywhere({ audience: "members" });
    expect(await surfaces(null, shopId, id)).toEqual(all(false));
    expect(await surfaces(await customer(), shopId, id)).toEqual(all(false));
    expect(await surfaces(await customer({ memberOf: shopId }), shopId, id)).toEqual(all(true));
  });

  it("[P3-05] segment: only a member in that segment now", async () => {
    const { shopId, id } = await everywhere({ audience: "segment", audienceSegment: "new" });
    const inside = await customer();
    await makeMembership(inside.userId, shopId, { joinedAt: at(-DAY) });
    const outside = await customer();
    await makeMembership(outside.userId, shopId, { joinedAt: at(-90 * DAY) });
    expect(await surfaces(inside, shopId, id)).toEqual(all(true));
    expect(await surfaces(outside, shopId, id)).toEqual(all(false));
  });

  it("[P3-05] C-138: a restricted shop's offers stay listed but never featured; suspended and closed are hidden", async () => {
    const { shopId, id } = await everywhere();
    for (const viewer of [null, await customer()]) {
      for (const status of ["active", "restricted", "suspended", "closed"] as const) {
        await setShopStatus((await shopOf(shopId)).id, status);
        await bumpOffersFeed();
        const listed = status === "active" || status === "restricted";
        expect(await surfaces(viewer, shopId, id), status).toEqual({
          ...all(listed),
          featured: status === "active",
          label: status === "active",
        });
      }
    }
  });

  const shopOf = async (id: string) => {
    const [row] = await db()
      .select({ id: shops.id })
      .from(shops)
      .where(sql`${shops.id} = ${id}`);
    if (!row) throw new Error("no shop");
    return row;
  };
});

describe("[P3-05] featured, today's offer, saved", () => {
  it("[P3-05] at most 3 featured, one per shop, only inside their slot", async () => {
    const want: string[] = [];
    for (let i = 0; i < 5; i++) {
      const shop = await makeShop();
      await live(shop.id, { startsAt: at(-2 * DAY) });
      const newest = await live(shop.id);
      const over = i === 0; // the first slot has ended
      // The feed's own cap of 3, behind the database's (0091's guard refuses a 4th slot at an instant): the guard is
      // off for this one insert only, inside its own transaction (DDL is transactional; no other session sees it off).
      await db().transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE featured_slots DISABLE TRIGGER featured_slots_guard`);
        await tx.insert(featuredSlots).values({
          shopId: shop.id,
          startsAt: at(-10 * DAY + i * MIN),
          endsAt: over ? T : at(DAY),
        });
        await tx.execute(sql`ALTER TABLE featured_slots ENABLE TRIGGER featured_slots_guard`);
      });
      if (!over && want.length < 3) want.push(newest);
    }
    expect(idsOf(await loadFeatured(null, COUNTRY_CODES, T))).toEqual(want);
  });

  it("[P3-13] a Featured card carries its slot and leaves at the slot's end, even from the cache; the offer page labels it only inside the slot", async () => {
    const shop = await makeShop();
    const id = await live(shop.id);
    const slotEnds = at(MIN);
    await db()
      .insert(featuredSlots)
      .values({ shopId: shop.id, startsAt: at(-DAY), endsAt: slotEnds });
    const [card] = await loadFeatured(null, COUNTRY_CODES, T);
    expect(card?.id).toBe(id);
    expect(card?.slot).toEqual({
      startsAt: at(-DAY).toISOString(),
      endsAt: slotEnds.toISOString(),
    });
    expect((await loadOfferDetail(null, id, T))?.featured).toBe(true);
    // Warm cache (no bump), the slot's end: the offer still runs, but its card leaves the Featured block.
    expect(await loadFeatured(null, COUNTRY_CODES, slotEnds)).toEqual([]);
    expect((await loadFeed(null, ALL, slotEnds)).cards.map((c) => c.id)).toContain(id);
    expect((await loadOfferDetail(null, id, slotEnds))?.featured).toBe(false);
    expect((await loadOfferDetail(await customer(), id, slotEnds))?.featured).toBe(false);
    // A slot that hasn't started labels nothing either.
    await db().delete(featuredSlots);
    await db()
      .insert(featuredSlots)
      .values({ shopId: shop.id, startsAt: at(MIN), endsAt: at(DAY) });
    expect((await loadOfferDetail(null, id, T))?.featured).toBe(false);
  });

  it("[P3-05] the landing shows today's Drop first, else the newest offer, else nothing", async () => {
    const shop = await makeShop();
    expect(await loadTodaysOffer(shop.id, T)).toBeNull();
    const plain = await live(shop.id, { startsAt: at(-MIN) });
    await bumpOffersFeed();
    expect((await loadTodaysOffer(shop.id, T))?.id).toBe(plain);
    const startsAt = at(-60 * MIN);
    const drop = await makeOffer(shop.id, {
      kind: "daily_drop",
      startsAt,
      endsAt: dropEndsAt(startsAt),
    });
    await bumpOffersFeed();
    expect((await loadTodaysOffer(shop.id, T))?.id).toBe(drop);
  });

  it("[P3-05] a bookmark is the customer's own; an unreadable or unknown offer is NOT_FOUND", async () => {
    const shop = await makeShop();
    const id = await live(shop.id);
    const hidden = await live(shop.id, { audience: "members" });
    const [a, b] = [await customer(), await customer()];
    const { cards } = await loadFeed(a, ALL, T);
    await saveOffer(a, { offerId: id, saved: true });
    await saveOffer(a, { offerId: id, saved: true });
    expect(await loadSavedIds(a, cards)).toEqual([id]);
    expect(await loadSavedIds(b, cards)).toEqual([]);
    expect(await loadSavedIds(null, cards)).toEqual([]);
    await saveOffer(a, { offerId: id, saved: false });
    expect(await db().select().from(savedOffers).where(eq(savedOffers.offerId, id))).toEqual([]);
    for (const offerId of [hidden, crypto.randomUUID()]) {
      await expect(saveOffer(a, { offerId, saved: true })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }
  });
});

it("[P3-06] a sold-out offer stays listed and says so on every surface; its limits show", async () => {
  const shop = await makeShop();
  const id = await live(shop.id, { stockLimit: 2, claimsPerCustomer: 2 });
  const open = await live(shop.id);
  const shown = async () => ({
    feed: (await loadFeed(null, ALL, T)).cards.find((c) => c.id === id)?.soldOut,
    detail: (await loadOfferDetail(null, id, T))?.soldOut,
    customer: (await loadOfferDetail(await customer(), id, T))?.soldOut,
    shop: (await loadShopOffers(null, shop.id, T)).find((c) => c.id === id)?.soldOut,
  });
  expect(await shown()).toEqual({ feed: false, detail: false, customer: false, shop: false });
  await db().update(offers).set({ claimedCount: 2 }).where(eq(offers.id, id));
  await bumpOffersFeed();
  expect(await shown()).toEqual({ feed: true, detail: true, customer: true, shop: true });
  expect(await loadOfferDetail(null, id, T)).toMatchObject({ claimsPerCustomer: 2, stockLimit: 2 });
  expect((await loadOfferDetail(null, open, T))?.soldOut).toBe(false);
});

describe("[P3-05] near me", () => {
  it("[P3-05] within 5 km, nearest first; further away is left out; nothing near is an empty page", async () => {
    const here = { lat: 52.6369, lng: -1.1332 };
    const place = async (dLat: number) =>
      live((await makeShop({ location: { lat: here.lat + dLat, lng: here.lng } })).id);
    const far = await place(0.03); // ~3.3 km
    const close = await place(0.005); // ~560 m
    await place(0.05); // ~5.6 km
    await live((await makeShop({ location: null })).id);
    const page = await loadNearMe(null, here, ALL, T);
    expect(idsOf(page.cards)).toEqual([close, far]);
    expect(page.cards[0]?.distanceM).toBeGreaterThan(500);
    expect(page.cards[0]?.distanceM).toBeLessThan(620);
    expect((await loadNearMe(null, { lat: 58, lng: -5 }, ALL, T)).cards).toEqual([]);
  });

  it("[P3-05] near-me pages continue by distance without gaps", async () => {
    const here = { lat: 53.48, lng: -2.24 };
    const shop = await makeShop({ location: here });
    const made: string[] = [];
    for (let i = 0; i < FEED_PAGE_SIZE + 2; i++) made.push(await live(shop.id));
    const one = await loadNearMe(null, here, ALL, T);
    const two = await loadNearMe(null, here, { ...ALL, after: one.next }, T);
    expect([...idsOf(one.cards), ...idsOf(two.cards)].sort()).toEqual([...made].sort());
  });

  it("[P3-05] the position and postcode reach no log line and no redis-cache key or value", async () => {
    const here = { lat: 51.123456, lng: -0.654321 };
    await live((await makeShop({ location: here })).id);
    const lines: unknown[][] = [];
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(log(), level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    );
    await loadNearMe(null, here, ALL, T);
    await loadFeed(null, ALL, T);
    const down = { lookup: () => Promise.reject(new Error("no answer for SW1A 1AA")) };
    expect(await lookupPostcodePrivately("SW1A 1AA", down)).toEqual({ kind: "unavailable" });
    expect(await lookupPostcodePrivately("sw1a1aa")).toMatchObject({ kind: "found" });
    // A failing query must not carry its parameters out.
    const err = await loadNearMe(null, { lat: 91, lng: -0.654321 }, ALL, T).catch(String);
    spies.forEach((s) => {
      s.mockRestore();
    });

    const redis = cacheRedis();
    const keys = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}*`);
    const values = await Promise.all(
      keys.map(async (k) => ((await redis.type(k)) === "string" ? await redis.get(k) : "")),
    );
    const seen = JSON.stringify([lines, keys, values, err]);
    for (const secret of ["51.123456", "0.654321", "SW1A 1AA", "SW1A1AA", "sw1a1aa"]) {
      expect(seen, secret).not.toContain(secret);
    }
    expect(err).toContain("22023");
  });
});

describe("[IC-2] one country at a time", () => {
  const only = (country: CountryCode) => ({ ...ALL, countries: [country] });
  const shopIn = (country: CountryCode) => makeShop({ country });

  it("[IC-2] feed, search, Drops and Featured show the country asked for; later pages too", async () => {
    const [uk, sa] = [await shopIn("GB"), await shopIn("SA")];
    const startsAt = at(-60 * MIN);
    const made = new Map<string, { drop: string; all: string[] }>();
    for (const shop of [uk, sa]) {
      const all: string[] = [];
      for (let i = 0; i < FEED_PAGE_SIZE + 1; i++)
        all.push(
          await live(shop.id, { title: `Dates ${String(i)}`, startsAt: at(-DAY - i * MIN) }),
        );
      const drop = await makeOffer(shop.id, {
        kind: "daily_drop",
        title: "Dates drop",
        startsAt,
        endsAt: dropEndsAt(startsAt),
      });
      await db()
        .insert(featuredSlots)
        .values({ shopId: shop.id, startsAt: at(-DAY), endsAt: at(DAY) });
      made.set(shop.id, { drop, all: [...all, drop].sort() });
    }
    await bumpOffersFeed();
    for (const viewer of [null, await customer()]) {
      for (const [country, shop] of [
        ["GB", uk],
        ["SA", sa],
      ] as const) {
        const want = made.get(shop.id);
        for (const search of [null, "dates"]) {
          const one = await loadFeed(viewer, { ...only(country), search }, T);
          expect(one.next, country).not.toBeNull();
          const two = await loadFeed(viewer, { ...only(country), search, after: one.next }, T);
          expect([...idsOf(one.cards), ...idsOf(two.cards)].sort(), country).toEqual(want?.all);
        }
        expect(idsOf(await loadDrops(viewer, [country], T))).toEqual([want?.drop]);
        expect((await loadFeatured(viewer, [country], T)).map((c) => c.shopId)).toEqual([shop.id]);
      }
      expect((await loadFeed(viewer, only("PK"), T)).cards).toEqual([]);
    }
  });

  it("[IC-2] the cache keeps each country's list, and the list of all countries, apart", async () => {
    const [uk, sa] = [await live((await shopIn("GB")).id), await live((await shopIn("SA")).id)];
    await bumpOffersFeed();
    // Twice: the second round answers from the cache.
    for (let i = 0; i < 2; i++) {
      expect(idsOf((await loadFeed(null, only("GB"), T)).cards)).toEqual([uk]);
      expect(idsOf((await loadFeed(null, only("SA"), T)).cards)).toEqual([sa]);
      expect(idsOf((await loadFeed(null, ALL, T)).cards).sort()).toEqual([uk, sa].sort());
    }
    // The same countries in another order are the same entry: the shop's new offer isn't seen before the bump.
    await live((await shopIn("GB")).id);
    const turned = { ...ALL, countries: [...COUNTRY_CODES].reverse() };
    expect((await loadFeed(null, turned, T)).cards).toHaveLength(2);
  });

  it("[IC-2] three Featured shops in each of four countries: every country shows its own three, with one country off too (M1)", async () => {
    const want = new Map<CountryCode, string[]>();
    // The off country's bookings are the oldest: they must not push out a place that was paid for.
    let minute = 0;
    for (const country of ["IN", "PK", "SA", "GB"] as const) {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const shop = await shopIn(country);
        ids.push(await live(shop.id));
        await db()
          .insert(featuredSlots)
          .values({ shopId: shop.id, startsAt: at(-DAY + minute++ * MIN), endsAt: at(DAY) });
      }
      want.set(country, ids);
    }
    await bumpOffersFeed();
    for (const country of ["GB", "SA", "PK"] as const) {
      const ids = want.get(country) ?? [];
      expect(idsOf(await loadFeatured(null, [country], T)), country).toEqual(ids);
      expect((await loadOfferDetail(null, ids[2] ?? "", T))?.featured, country).toBe(true);
    }
  });

  it("[IC-2] near me: the position decides, among the countries that are on", async () => {
    const riyadh = { lat: 24.7136, lng: 46.6753 };
    const id = await live((await makeShop({ country: "SA", location: riyadh })).id);
    expect(idsOf((await loadNearMe(null, riyadh, ALL, T)).cards)).toEqual([id]);
    const off = { ...ALL, countries: ["GB", "PK"] as const };
    expect((await loadNearMe(null, riyadh, off, T)).cards).toEqual([]);
  });

  it("[IC-2] a customer's own countries: current memberships only", async () => {
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    const joinedAt = new Date("2026-12-01T10:00:00Z");
    await makeMembership(u.id, (await shopIn("PK")).id, { joinedAt });
    await makeMembership(u.id, (await shopIn("SA")).id, { leftAt: new Date() });
    expect(await listOwnCountries(mintCustomerScope({ userId: u.id }))).toEqual([
      { country: "PK", joinedAt },
    ]);
  });
});
