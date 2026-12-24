import { randomInt } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { encodeFeedCursor } from "@/lib/marketplace/cursor";
import { MARKET_PAGE_SIZE, type ListingCard } from "@/lib/marketplace/feed";
import {
  type CustomerScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
} from "@/server/authz/scope";
import { cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  listingPhotos,
  listings,
  marketplaceSellers,
  uploads,
  userBlocks,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { lookupOutcodePrivately } from "@/server/integrations/postcodes";
import { cacheUrl } from "@/server/jobs/connection";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import {
  blockSeller,
  findNearListings,
  loadListingDetail,
  loadMarketFeed,
  loadNearListings,
  loadOwnBlocks,
  loadSellerProfile,
  MARKET_READ_ERRORS,
  unblockSeller,
} from "@/server/services/listing-reads";
import { makeCustomerProfile, makeUser, makeShop } from "@/server/testing/factories";
import { scanKeys } from "../support/redis-keys";

/**
 * [P4-01] step E (plan docs/phases/P4-01-plan.md §4, §9): the Market's reads against the real database — home,
 * category, search, near me, detail, similar nearby, seller profile — under a visitor's and a customer's scope, with
 * expiry, closed seller accounts and blocks both ways filtered by the app and by RLS / the read definers (0124).
 * Listings are seeded by the owner role (no guard), so status, times and places are exact.
 */

const DAY = 86_400_000;
type Query = { search: string | null; category: string | null; cursor: string | null };
const ALL: Query = { search: null, category: null, cursor: null };
const VISITOR = publicScope("test: the public marketplace");
const CENTRES = {
  NW1: { lat: 51.5352, lng: -0.1427 },
  E14: { lat: 51.505, lng: -0.0201 },
  LE1: { lat: 52.6331, lng: -1.1307 },
} as const;

type Seller = { id: string; scope: CustomerScope; code: string };

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length))).join("");

async function customer(fullName = "Bea Buyer"): Promise<CustomerScope> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { fullName });
  return mintCustomerScope({ userId: u.id });
}

async function seller(fullName = "Ayesha Khan Begum"): Promise<Seller> {
  const u = await makeUser({ email: `seller.${newId()}@test.moz.invalid` });
  await makeCustomerProfile(u.id, {
    fullName,
    isAdultConfirmed: true,
    adultConfirmedAt: new Date(),
  });
  const code = sellerCode();
  await db().insert(marketplaceSellers).values({ userId: u.id, sellerCode: code });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }), code };
}

let clock = Date.now() - 60 * 60_000;

async function listing(
  sellerId: string,
  o: {
    status?: "active" | "pending_review" | "sold" | "ended" | "removed";
    title?: string;
    description?: string;
    category?: string;
    district?: keyof typeof CENTRES | null;
    expiresAt?: Date;
    createdAt?: Date;
    business?: { name: string; address: string };
  } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  const district = o.district === undefined ? "NW1" : o.district;
  clock += 1_000;
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: o.title ?? "Road bike",
      description: o.description ?? "Barely used. Collection only.",
      pricePence: 12_000,
      category: o.category ?? "sports",
      areaLabel: district ?? "Camden",
      areaDistrict: district,
      areaPoint: district ? CENTRES[district] : null,
      sellerType: o.business ? "business" : "private",
      businessName: o.business?.name ?? null,
      businessAddress: o.business?.address ?? null,
      contactPhoneEnc: null,
      contactPhoneKeyId: null,
      createdAt: o.createdAt ?? new Date(clock),
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

/** A ready listing photo on `listingId` (the worker's part, by the owner role). */
async function photo(sellerId: string, listingId: string, position = 0): Promise<string> {
  const id = newId();
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: null,
      ownerUserId: sellerId,
      requestedBy: sellerId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: 1000,
      status: "ready",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      processedAt: new Date(),
      attachedAt: new Date(),
      etag: "etag",
      variants: [
        { format: "webp", width: 640, height: 480, key: `listing-photos/${id}/w640.webp` },
        { format: "webp", width: 1280, height: 960, key: `listing-photos/${id}/w1280.webp` },
        { format: "avif", width: 640, height: 480, key: `listing-photos/${id}/w640.avif` },
      ],
    });
  await db().insert(listingPhotos).values({ listingId, uploadId: id, position });
  return id;
}

const ids = (cards: readonly ListingCard[]) => cards.map((c) => c.id);
const feedIds = async (viewer: CustomerScope | null, q: Partial<Query> = {}) =>
  ids((await loadMarketFeed(viewer, { ...ALL, ...q })).cards);

beforeEach(async () => {
  await db().delete(listings);
  await bumpMarketFeed();
});

describe("[P4-01] the Market feed: live listings only, newest first", () => {
  it("[P4-01] pending, sold, ended, removed and expired listings never show; the rest newest first", async () => {
    const s = await seller();
    const older = await listing(s.id);
    const newer = await listing(s.id);
    for (const status of ["pending_review", "sold", "ended", "removed"] as const)
      await listing(s.id, { status });
    await listing(s.id, { expiresAt: new Date(Date.now() - 1000) });
    const buyer = await customer();
    expect(await feedIds(null)).toEqual([newer, older]);
    expect(await feedIds(buyer)).toEqual([newer, older]);
  });

  it("[P4-01] a category filters; one outside the content setting matches nothing", async () => {
    const s = await seller();
    const bike = await listing(s.id, { category: "sports" });
    await listing(s.id, { category: "books" });
    expect(await feedIds(null, { category: "sports" })).toEqual([bike]);
    expect(await feedIds(null, { category: "not_a_category" })).toEqual([]);
  });

  it("[P4-01] keyset pages: no duplicates or gaps when new listings arrive between pages", async () => {
    const s = await seller();
    const made: string[] = [];
    for (let i = 0; i < MARKET_PAGE_SIZE + 3; i++) made.push(await listing(s.id));
    const one = await loadMarketFeed(null, ALL);
    expect(one.cards).toHaveLength(MARKET_PAGE_SIZE);
    expect(one.next).not.toBeNull();
    await listing(s.id); // newer than every page: never in a later page
    const two = await loadMarketFeed(null, { ...ALL, cursor: one.next });
    expect(two.next).toBeNull();
    expect([...ids(one.cards), ...ids(two.cards)].sort()).toEqual([...made].sort());
  });

  it("[P4-01] a tampered cursor is refused, not read", async () => {
    const err = await loadMarketFeed(null, { ...ALL, cursor: "eyJ0IjoiMSJ9" }).catch(
      (e: unknown) => e,
    );
    expect(isAppError(err) && err.code === "VALIDATION" && err.message).toBe(
      MARKET_READ_ERRORS.cursor,
    );
  });

  it("[P4-01] a card names the seller by first name and initial, or the business; photos come from the public copy", async () => {
    const s = await seller("ayesha khan begum");
    const own = await listing(s.id);
    const shop = await listing(s.id, {
      business: { name: "AK Phones", address: "1 High St, Leeds" },
    });
    const upload = await photo(s.id, own);
    const cards = (await loadMarketFeed(null, ALL)).cards;
    const byId = new Map(cards.map((c) => [c.id, c]));
    expect(byId.get(own)?.sellerName).toBe("Ayesha K.");
    expect(byId.get(shop)?.sellerName).toBe("AK Phones");
    expect(byId.get(own)?.photo?.url).toMatch(
      new RegExp(`/public/listings/${upload}/w1280\\.webp$`),
    );
    expect(byId.get(own)?.photo?.srcSet).toContain(`public/listings/${upload}/w640.webp 640w`);
    expect(byId.get(shop)?.photo).toBeNull();
    const html = JSON.stringify(cards);
    for (const secret of ["Khan", "Begum", "seller.", s.id]) expect(html).not.toContain(secret);
  });
});

describe("[P4-01] search (trigram, escaped)", () => {
  it("[P4-01] finds words in the title or description; % and _ are text, not wildcards", async () => {
    const s = await seller();
    const bike = await listing(s.id, { title: "Carbon road bike" });
    const sofa = await listing(s.id, { title: "Sofa", description: "Grey corner sofa, 50% off" });
    await listing(s.id, { title: "Table", description: "Oak, seats 6" });
    expect(await feedIds(null, { search: "road bike" })).toEqual([bike]);
    expect(await feedIds(null, { search: "CORNER" })).toEqual([sofa]);
    expect(await feedIds(null, { search: "50%" })).toEqual([sofa]);
    expect(await feedIds(null, { search: "%%%" })).toEqual([]);
    expect(await feedIds(null, { search: "o_k" })).toEqual([]);
    // Under 3 characters: no search, the whole feed.
    expect(await feedIds(null, { search: "zz" })).toHaveLength(3);
  });

  it("[P4-01] search pages keep their order and stop at the end", async () => {
    const s = await seller();
    const made: string[] = [];
    for (let i = 0; i < MARKET_PAGE_SIZE + 2; i++)
      made.push(await listing(s.id, { title: `Lamp ${String(i)}` }));
    await listing(s.id, { title: "Chair" });
    const one = await loadMarketFeed(null, { ...ALL, search: "lamp" });
    const two = await loadMarketFeed(null, { ...ALL, search: "lamp", cursor: one.next });
    expect(ids(one.cards)).toEqual([...made].reverse().slice(0, MARKET_PAGE_SIZE));
    expect([...ids(one.cards), ...ids(two.cards)].sort()).toEqual([...made].sort());
    expect(two.next).toBeNull();
  });

  it("[P4-01] the search definer answers visitors and customers only, ids only", async () => {
    const s = await seller();
    await listing(s.id, { title: "Kettle" });
    const shop = await makeShop();
    const team = mintShopScope({ userId: s.id, shopId: shop.id, role: "owner" });
    const err = await withScope(team, (q) =>
      q.execute(sql`SELECT * FROM public.listing_feed_search('%kettle%', NULL, NULL, NULL, 5)`),
    ).catch((e: unknown) => e);
    expect(String((err as { cause?: unknown }).cause ?? err)).toContain(
      "visitors and customers only",
    );
  });
});

describe("[P4-01] blocks hide listings both ways", () => {
  it("[P4-01] home, search, near me, similar and the profile drop a blocked seller for both sides; unblock restores", async () => {
    const s = await seller();
    const theirs = await listing(s.id, { title: "Blocked lamp" });
    const theirs2 = await listing(s.id, { title: "Blocked chair" });
    const b = await seller("Bob Buyer");
    const mine = await listing(b.id, { title: "Bob lamp" });
    const other = await seller("Cat Other");
    const neutral = await listing(other.id, { title: "Cat lamp" });

    expect(await blockSeller(b.scope, { listingId: theirs })).toEqual({ done: true });
    // The blocker no longer sees the seller…
    expect((await feedIds(b.scope)).sort()).toEqual([mine, neutral].sort());
    expect((await feedIds(b.scope, { search: "lamp" })).sort()).toEqual([mine, neutral].sort());
    const near = await loadNearListings(b.scope, CENTRES.NW1, ALL);
    expect(ids(near.cards).sort()).toEqual([mine, neutral].sort());
    expect(await loadSellerProfile(b.scope, s.code)).toBeNull();
    expect(await loadListingDetail(b.scope, theirs)).toBeNull();
    const view = await loadListingDetail(b.scope, neutral);
    expect(view?.kind === "live" && ids(view.similar)).toEqual([mine]);
    // …nor the seller the blocker.
    expect((await feedIds(s.scope)).sort()).toEqual([theirs, theirs2, neutral].sort());
    expect(await loadSellerProfile(s.scope, b.code)).toBeNull();
    // A visitor and a third customer see everyone.
    expect(await feedIds(null)).toHaveLength(4);
    expect(await feedIds(other.scope)).toHaveLength(4);

    // Me lists the block (first name + initial, date); unblock restores.
    expect(await loadOwnBlocks(b.scope)).toEqual([
      { sellerCode: s.code, name: "Ayesha K.", blockedAt: expect.any(String) as string },
    ]);
    expect(await unblockSeller(b.scope, s.code)).toEqual({ done: true });
    expect(await feedIds(b.scope)).toHaveLength(4);
    expect(await loadOwnBlocks(b.scope)).toEqual([]);
  });

  it("[P4-01] RLS alone (no app filter) hides a blocked seller's listings both ways and shows visitors live ones only", async () => {
    const s = await seller();
    const theirs = await listing(s.id);
    await listing(s.id, { status: "pending_review" });
    await listing(s.id, { expiresAt: new Date(Date.now() - 1000) });
    const b = await seller("Bob Buyer");
    const mine = await listing(b.id);
    await db().insert(userBlocks).values({ blockerId: s.id, blockedId: b.id });
    const raw = (scope: CustomerScope | typeof VISITOR) =>
      withScope(scope, (q) => q.select({ id: listings.id }).from(listings)).then((r) =>
        r.map((x) => x.id).sort(),
      );
    // The seller sees all their own rows and not the blocked buyer's; the buyer doesn't see the blocker's.
    expect((await raw(s.scope)).length).toBe(3);
    expect(await raw(s.scope)).not.toContain(mine);
    expect(await raw(b.scope)).toEqual([mine]);
    expect(await raw(VISITOR)).toEqual([theirs, mine].sort());
    // Photos follow the listing for visitors too.
    await photo(s.id, theirs);
    const visiblePhotos = await withScope(VISITOR, (q) =>
      q.select({ id: listingPhotos.listingId }).from(listingPhotos),
    );
    expect(visiblePhotos.map((p) => p.id)).toEqual([theirs]);
    const hiddenPhotos = await withScope(b.scope, (q) =>
      q.select({ id: listingPhotos.listingId }).from(listingPhotos),
    );
    expect(hiddenPhotos).toEqual([]);
  });

  it("[P4-01] block and unblock answer the same for an unknown listing or code and for the caller themself", async () => {
    const b = await seller("Bob Buyer");
    const mine = await listing(b.id);
    expect(await blockSeller(b.scope, { listingId: newId() })).toEqual({ done: true });
    expect(await blockSeller(b.scope, { sellerCode: "zzzzzzzzzzzz" })).toEqual({ done: true });
    expect(await blockSeller(b.scope, { listingId: mine })).toEqual({ done: true });
    expect(await blockSeller(b.scope, { sellerCode: b.code })).toEqual({ done: true });
    expect(await unblockSeller(b.scope, "zzzzzzzzzzzz")).toEqual({ done: true });
    expect(await db().select().from(userBlocks).where(eq(userBlocks.blockerId, b.id))).toEqual([]);
  });

  it("[P4-01] a customer's unblock removes only their own block, never someone else's", async () => {
    const s = await seller();
    await listing(s.id);
    const [b, c] = [await customer(), await customer()];
    await blockSeller(b, { sellerCode: s.code });
    await blockSeller(c, { sellerCode: s.code });
    await unblockSeller(c, s.code);
    const left = await db().select().from(userBlocks).where(eq(userBlocks.blockedId, s.id));
    expect(left.map((r) => r.blockerId)).toEqual([b.userId]);
  });
});

describe("[P4-01] closed seller accounts and expiry", () => {
  it("[P4-01] an admin-blocked or erased seller's listings leave every view (the seller still sees their own)", async () => {
    const blocked = await seller();
    const a = await listing(blocked.id, { title: "Blocked seller lamp" });
    const erased = await seller();
    const e = await listing(erased.id, { title: "Erased seller lamp" });
    const buyer = await customer();
    expect(await feedIds(null)).toHaveLength(2);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));
    await bumpMarketFeed();
    for (const viewer of [null, buyer]) {
      expect(await feedIds(viewer)).toEqual([]);
      expect(await feedIds(viewer, { search: "seller lamp" })).toEqual([]);
      expect(ids((await loadNearListings(viewer, CENTRES.NW1, ALL)).cards)).toEqual([]);
      expect(await loadListingDetail(viewer, a)).toBeNull();
      expect(await loadListingDetail(viewer, e)).toBeNull();
      expect(await loadSellerProfile(viewer, blocked.code)).toBeNull();
    }
    expect(await loadListingDetail(blocked.scope, a)).toMatchObject({ kind: "live" });
  });

  it("[P4-01] an expired listing leaves home, search, category, similar and the profile; its page says it has ended", async () => {
    const s = await seller();
    const live = await listing(s.id, { title: "Desk lamp" });
    const gone = await listing(s.id, {
      title: "Desk chair",
      expiresAt: new Date(Date.now() - 1000),
    });
    const sold = await listing(s.id, { status: "sold" });
    const pending = await listing(s.id, { status: "pending_review" });
    const removed = await listing(s.id, { status: "removed" });
    const buyer = await customer();
    expect(await feedIds(buyer)).toEqual([live]);
    expect(await feedIds(buyer, { search: "desk" })).toEqual([live]);
    expect(await feedIds(buyer, { category: "sports" })).toEqual([live]);
    expect(ids((await loadSellerProfile(buyer, s.code))?.listings ?? [])).toEqual([live]);
    const view = await loadListingDetail(buyer, live);
    expect(view?.kind === "live" && view.similar).toEqual([]);
    for (const id of [gone, sold]) {
      expect(await loadListingDetail(buyer, id)).toEqual({ kind: "ended" });
      expect(await loadListingDetail(null, id)).toEqual({ kind: "ended" });
    }
    for (const id of [pending, removed, newId()]) {
      expect(await loadListingDetail(buyer, id)).toBeNull();
      expect(await loadListingDetail(null, id)).toBeNull();
    }
    // The owner sees their own in any state.
    expect(await loadListingDetail(s.scope, pending)).toMatchObject({
      kind: "own",
      listing: { status: "pending_review", own: true, photos: [] },
    });
  });

  it("[P4-01] a visitor's cached page drops a listing whose time ran out since it was cached", async () => {
    const s = await seller();
    const soon = await listing(s.id, { expiresAt: new Date(Date.now() + 60_000) });
    const later = await listing(s.id);
    expect(await feedIds(null)).toEqual([later, soon]);
    const inTwoMinutes = new Date(Date.now() + 120_000);
    expect(ids((await loadMarketFeed(null, ALL, inTwoMinutes)).cards)).toEqual([later]);
  });

  it("[P4-01] visitors read the cache (60 s) until a listing change; customers always read the database", async () => {
    const s = await seller();
    const first = await listing(s.id);
    expect(await feedIds(null)).toEqual([first]);
    const second = await listing(s.id); // written by the owner role: no bump
    expect(await feedIds(null)).toEqual([first]);
    expect(await feedIds(await customer())).toEqual([second, first]);
    await bumpMarketFeed();
    expect(await feedIds(null)).toEqual([second, first]);
    const keys = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}cache:market-feed:*`);
    expect(keys.length).toBeGreaterThan(0);
  });
});

describe("[P4-01] near me and similar nearby", () => {
  it("[P4-01] nearest district first within 25 km; town-only and far listings never show", async () => {
    const s = await seller();
    const camden = await listing(s.id, { district: "NW1" });
    const docks = await listing(s.id, { district: "E14" });
    await listing(s.id, { district: "LE1" });
    await listing(s.id, { district: null });
    const page = await loadNearListings(null, CENTRES.NW1, ALL);
    expect(ids(page.cards)).toEqual([camden, docks]);
    expect(page.cards[0]?.distanceM).toBe(0);
    expect(page.cards[1]?.distanceM).toBeGreaterThan(5_000);
  });

  it("[P4-01] near me pages by distance, newest first within a district, with no duplicates or gaps", async () => {
    const s = await seller();
    const nw1: string[] = [];
    const e14: string[] = [];
    for (let i = 0; i < MARKET_PAGE_SIZE + 2; i++) {
      const district = i % 2 ? "NW1" : "E14";
      (district === "NW1" ? nw1 : e14).push(await listing(s.id, { district }));
    }
    const one = await loadNearListings(null, CENTRES.NW1, ALL);
    // A listing posted between pages sorts before the cursor (nearest, newest): page two neither repeats nor skips.
    await listing(s.id, { district: "NW1" });
    const two = await loadNearListings(null, CENTRES.NW1, { ...ALL, cursor: one.next });
    expect(one.cards).toHaveLength(MARKET_PAGE_SIZE);
    // Every listing in a district shares its centre: equal distances show the newest first.
    expect([...ids(one.cards), ...ids(two.cards)]).toEqual([...nw1.reverse(), ...e14.reverse()]);
    // A feed cursor is not a near-me cursor.
    const err = await loadNearListings(null, CENTRES.NW1, {
      ...ALL,
      cursor: encodeFeedCursor({ at: "1", id: newId() }),
    }).catch((e: unknown) => e);
    expect(isAppError(err) && err.code).toBe("VALIDATION");
  });

  it("[P4-01] the buyer types a district or full postcode; unknown and unavailable are answered kindly", async () => {
    const s = await seller();
    const camden = await listing(s.id, { district: "NW1" });
    expect(await findNearListings(null, "nw1 7ab", ALL)).toMatchObject({ kind: "found" });
    expect(
      ids(((await findNearListings(null, "NW1", ALL)) as { cards: ListingCard[] }).cards),
    ).toEqual([camden]);
    expect(await findNearListings(null, "ZZ9", ALL)).toEqual({ kind: "not_found" });
    expect(await findNearListings(null, "ZZ1", ALL)).toEqual({ kind: "unavailable" });
    expect(await findNearListings(null, "Camden", ALL)).toEqual({ kind: "invalid" });
  });

  it("[P4-01] the buyer's district reaches no log line, no redis-cache key or value, and no answer", async () => {
    const s = await seller();
    await listing(s.id, { district: "E14" });
    // Only what this test writes is scanned (earlier visitors' pages hold listings' public area labels).
    const redis = cacheRedis();
    const stale = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}cache:*`);
    if (stale.length > 0) await redis.del(...stale);
    const lines: unknown[][] = [];
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(log(), level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    );
    const answer = await findNearListings(null, "NW1 7AB", ALL);
    await loadMarketFeed(null, ALL);
    const down = { lookupOutcode: () => Promise.reject(new Error("no answer for NW1")) };
    expect(await lookupOutcodePrivately("NW1", down)).toEqual({ kind: "unavailable" });
    const err = await loadNearListings(null, { lat: 91, lng: -0.1427 }, ALL).catch(String);
    spies.forEach((spy) => {
      spy.mockRestore();
    });
    const keys = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}*`);
    const values = await Promise.all(
      keys.map(async (k) => ((await redis.type(k)) === "string" ? await redis.get(k) : "")),
    );
    const seen = JSON.stringify([lines, keys, values, err, answer]);
    expect(answer).toMatchObject({ kind: "found", cards: [{ areaLabel: "E14" }] });
    for (const secret of ["NW1", "7AB", "51.5352", "0.1427"])
      expect(seen, secret).not.toContain(secret);
    expect(err).toContain("22023");
  });

  it("[P4-01] similar nearby: same category, nearest first, never itself; a town listing gets the newest in its category", async () => {
    const s = await seller();
    const here = await listing(s.id, { district: "NW1" });
    const same = await listing(s.id, { district: "NW1" });
    const near = await listing(s.id, { district: "E14" });
    const newer = await listing(s.id, { district: "NW1" });
    await listing(s.id, { district: "NW1", category: "books" });
    await listing(s.id, { district: "LE1" });
    const town = await listing(s.id, { district: null });
    const buyer = await customer();
    const view = await loadListingDetail(buyer, here);
    // Equal distances (one district centre): the newest first.
    expect(view?.kind === "live" && ids(view.similar)).toEqual([newer, same, near]);
    const townView = await loadListingDetail(buyer, town);
    expect(townView?.kind === "live" && ids(townView.similar)).toHaveLength(5);
    expect(townView?.kind === "live" && ids(townView.similar)).not.toContain(town);
  });
});

describe("[P4-01] listing detail and seller profile", () => {
  it("[P4-01] detail shows the gallery, seller card and business details; never the surname, email or number", async () => {
    const s = await seller("Dev Patel Singh");
    const id = await listing(s.id, {
      business: { name: "DP Cycles", address: "2 Mill Rd, Leicester" },
    });
    const p0 = await photo(s.id, id, 0);
    const p1 = await photo(s.id, id, 1);
    const view = await loadListingDetail(null, id);
    if (view?.kind !== "live") throw new Error("expected a live listing");
    expect(view.listing.photos.map((p) => p.url.split("/").at(-2))).toEqual([p0, p1]);
    expect(view.listing).toMatchObject({
      businessName: "DP Cycles",
      businessAddress: "2 Mill Rd, Leicester",
      sellerName: "DP Cycles",
      own: false,
    });
    expect(view.seller).toMatchObject({ code: s.code, sellerType: "business", name: "DP Cycles" });
    const text = JSON.stringify(view);
    for (const secret of ["Patel", "Singh", "seller.", s.id, "contact"])
      expect(text).not.toContain(secret);
  });

  it("[P4-01] a private seller's profile: first name + initial, member since, live listings; unknown codes are 404", async () => {
    const s = await seller("Ayesha Khan");
    const a = await listing(s.id);
    await listing(s.id, { status: "sold" });
    const profile = await loadSellerProfile(null, s.code);
    expect(profile?.seller).toMatchObject({
      code: s.code,
      name: "Ayesha K.",
      sellerType: "private",
    });
    expect(ids(profile?.listings ?? [])).toEqual([a]);
    // Step G: the page leaves Report and Block off the seller's own profile.
    expect(profile?.own).toBe(false);
    expect((await loadSellerProfile(s.scope, s.code))?.own).toBe(true);
    expect((await loadSellerProfile(await customer(), s.code))?.own).toBe(false);
    expect(await loadSellerProfile(null, "zzzzzzzzzzzz")).toBeNull();
    expect(await loadSellerProfile(null, "NOT A CODE")).toBeNull();
    // A seller with no live listing has no profile (never a directory of users).
    const quiet = await seller();
    await listing(quiet.id, { status: "pending_review" });
    expect(await loadSellerProfile(null, quiet.code)).toBeNull();
  });

  it("[P4-01] the seller and block definers refuse shop and admin scopes", async () => {
    const shop = await makeShop();
    const s = await seller();
    const team = mintShopScope({ userId: s.id, shopId: shop.id, role: "owner" });
    for (const call of [
      sql`SELECT * FROM public.listing_sellers(ARRAY[${s.id}]::uuid[])`,
      sql`SELECT * FROM public.listing_photo_variants(ARRAY[]::uuid[])`,
      sql`SELECT public.listing_public_state(${newId()}::uuid)`,
      sql`SELECT public.marketplace_block_target(NULL, 'zzzzzzzzzzzz')`,
      sql`SELECT * FROM public.own_blocked_sellers()`,
    ]) {
      const err = await withScope(team, (q) => q.execute(call)).catch((e: unknown) => e);
      expect(String((err as { cause?: unknown }).cause ?? err)).toMatch(/only/);
    }
    // A visitor can't name block targets or read anyone's blocks.
    const err = await withScope(VISITOR, (q) =>
      q.execute(sql`SELECT * FROM public.own_blocked_sellers()`),
    ).catch((e: unknown) => e);
    expect(String((err as { cause?: unknown }).cause ?? err)).toContain("customers only");
  });
});
