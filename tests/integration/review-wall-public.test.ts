import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShopCode, ShopId } from "@/lib/brand";
import { boardWeek } from "@/lib/game/board";
import { newId } from "@/lib/id";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_CODE,
  REVIEW_SELLER_ID,
  REVIEW_SHOP_CODE,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
} from "@/server/auth/review-account";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type CustomerScope, mintCustomerScope, publicScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import { transaction, withScope } from "@/server/repos/_base";
import { readGameBoard } from "@/server/repos/game";
import { readBlockTarget } from "@/server/repos/listing-reads";
import { findJoinableShop } from "@/server/repos/shops";
import { loadGameShops } from "@/server/services/game";
import { blockSeller, loadNearListings, unblockSeller } from "@/server/services/listing-reads";
import {
  loadDrops,
  loadFeatured,
  loadNearMe,
  loadOfferDetail,
  loadShopOffers,
  loadTodaysOffer,
} from "@/server/services/offers-feed";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import { landingCacheKey, loadShopLandingFor } from "@/server/services/shop-landing";
import { readJoinableShop, shopPageTitle } from "@/server/services/shop-page";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeCustomerProfile, makeOffer, makeShop, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";
import type * as NextServer from "next/server";

/** W7 part 4b-2 (C-327): the pages a customer or a signed-out visitor opens by a code, an id or a place. */
vi.mock("next/server", async (original) => ({
  ...(await original<typeof NextServer>()),
  connection: () => Promise.resolve(),
  after: () => undefined,
}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, getAll: () => [], has: () => false }),
}));

const REAL_CODE = "aaaa00000001";
const REAL_LISTING = "0198a000-0000-7000-8000-000000000001";
const HERE = { lng: -0.12, lat: 51.5 };
const VISITOR = publicScope("test: a signed-out visitor");
const review = { code: REVIEW_SHOP_CODE as ShopCode, id: REVIEW_SHOP_ID as ShopId };
let customer: CustomerScope;
let reviewer: CustomerScope;
let seller = "";
let real: Awaited<ReturnType<typeof makeShop>>;
const offer = { real: "", review: "", realDrop: "", reviewDrop: "" };

const cachedLanding = (code: string) => cacheRedis().get(cacheKey(landingCacheKey(code)));
const forgetLandings = () =>
  cacheRedis().del(
    cacheKey(landingCacheKey(real.shopCode)),
    cacheKey(landingCacheKey(REVIEW_SHOP_CODE)),
  );

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  const [user, sellerUser] = [await makeUser(), await makeUser()];
  seller = sellerUser.id;
  await makeCustomerProfile(user.id);
  await makeCustomerProfile(seller);
  customer = mintCustomerScope({ userId: user.id });
  reviewer = mintCustomerScope({ userId: REVIEW_USER_ID });
  real = await makeShop();
  // Both shops on the same spot, past the review shop's seal: only the wall keeps them apart.
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`UPDATE shops
      SET location = ST_SetSRID(ST_MakePoint(${HERE.lng}, ${HERE.lat}), 4326)::geography`);
    await tx.execute(sql`INSERT INTO loyalty_programs (id, shop_id, version, earn_mode, earn_rate, ingot_size,
        main_reward, milestones, streak, tiers, reward_valid_days, active_from, rewards_from, created_by)
      SELECT ${newId()}, ${real.id}, version, earn_mode, earn_rate, ingot_size, main_reward, milestones, streak, tiers,
             reward_valid_days, active_from, rewards_from, created_by
        FROM loyalty_programs WHERE shop_id = ${REVIEW_SHOP_ID}`);
    // A slot for each: the review shop can't be featured (0169), so its own is put past the seal too.
    for (const shopId of [real.id, REVIEW_SHOP_ID])
      await tx.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
        VALUES (${newId()}, ${shopId}, now() - interval '1 hour', now() + interval '1 day')`);
  });
  offer.real = await makeOffer(real.id);
  offer.review = await makeOffer(REVIEW_SHOP_ID);
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code) VALUES (${seller}, ${REAL_CODE})`,
  );
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
      seller_type, expires_at, currency)
    VALUES (${REAL_LISTING}, ${seller}, 'active', 'Sample: real lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
      now() + interval '30 days', 'GBP')`);
  await forgetLandings();
});
afterAll(async () => {
  await forgetLandings();
});

describe("[P5-13] W7: the shop page behind a code or an id", () => {
  it("[P5-13] W7: the review shop opens for the reviewer alone, a real shop for everybody else", async () => {
    for (const viewer of [null, customer]) {
      for (const asked of [viewer, () => Promise.resolve(viewer)]) {
        expect((await loadShopLandingFor(asked, review.code)).kind).toBe("none");
        expect((await loadShopLandingFor(asked, real.shopCode)).kind).toBe("live");
      }
    }
    for (const asked of [reviewer, () => Promise.resolve(reviewer)]) {
      const own = await loadShopLandingFor(asked, "prv wsh");
      expect(own).toMatchObject({ kind: "live", shop: { id: review.id, name: "Sample Café" } });
      expect(own.kind === "live" && own.reward).not.toBeNull();
      // The real shop's shared entry is warm by now: it isn't served either.
      expect((await loadShopLandingFor(asked, real.shopCode)).kind).toBe("none");
    }
  });

  it("[P5-13] W7: what the reviewer sees never enters the shared cache, and what others see still does", async () => {
    await loadShopLandingFor(reviewer, review.code);
    await loadShopLandingFor(reviewer, real.shopCode);
    expect(await cachedLanding(review.code)).toBeNull();
    expect(await cachedLanding(real.shopCode)).toBeNull();
    // The page's way (the viewer is asked last) leaves the public's answer there, not the reviewer's.
    await loadShopLandingFor(() => Promise.resolve(reviewer), review.code);
    await loadShopLandingFor(() => Promise.resolve(reviewer), real.shopCode);
    expect(JSON.parse((await cachedLanding(review.code)) ?? "")).toEqual({ kind: "none" });
    expect(await cachedLanding(real.shopCode)).toContain(real.id);
    expect((await loadShopLandingFor(customer, real.shopCode)).kind).toBe("live");
    expect((await loadShopLandingFor(null, review.code)).kind).toBe("none");
  });

  it("[P5-13] W7: a code that names no shop never asks who is looking", async () => {
    const who = vi.fn(() => Promise.resolve(customer));
    expect((await loadShopLandingFor(who, "ZZZZZZ")).kind).toBe("none");
    expect((await loadShopLandingFor(who, "not a code")).kind).toBe("none");
    expect(who).not.toHaveBeenCalled();
    await loadShopLandingFor(who, real.shopCode);
    expect(who).toHaveBeenCalledTimes(1);
  });

  it("[P5-13] W7: /shops/[id] by id, and joining by code", async () => {
    const realId = real.id;
    expect(await readJoinableShop(customer, review.id)).toBeNull();
    expect(await shopPageTitle(customer, review.id)).toBeNull();
    expect((await readJoinableShop(customer, realId))?.code).toBe(real.shopCode);
    expect(await readJoinableShop(reviewer, realId)).toBeNull();
    expect(await shopPageTitle(reviewer, realId)).toBeNull();
    expect(await shopPageTitle(reviewer, review.id)).toBe("Sample Café");
    const join = (scope: CustomerScope, code: string) =>
      transaction(scope, async (tx) => (await findJoinableShop(scope, code, tx)).kind);
    expect(await join(customer, review.code)).toBe("none");
    expect(await join(customer, real.shopCode)).toBe("live");
    expect(await join(reviewer, real.shopCode)).toBe("none");
  });

  it("[P5-13] W7: /s/[code] itself: page, tab title and share picture, with an invite code too", async () => {
    const { default: Page, generateMetadata } = await import("@/app/(public)/s/[code]/page");
    const as = async <T>(scope: CustomerScope | null, run: () => Promise<T>): Promise<T> =>
      runAsPrincipal(
        scope &&
          (await loadPrincipal({
            userId: scope.userId,
            mfaVerified: false,
            sessionCreatedAt: new Date(),
          })),
        run,
      );
    const open = (scope: CustomerScope | null, code: string) =>
      as(scope, async () => {
        const params = Promise.resolve({ code });
        const meta = await generateMetadata({ params });
        const page = Page({ params, searchParams: Promise.resolve({ ref: "ABCDEFGH" }) });
        return {
          title: meta.title,
          shared: meta.openGraph !== undefined,
          page: await page.then(
            () => "shown",
            (err: unknown) => (err as { digest?: string }).digest,
          ),
        };
      });
    const gone = { title: "Shop not found", shared: false, page: "NEXT_HTTP_ERROR_FALLBACK;404" };
    for (const viewer of [null, customer]) {
      expect(await open(viewer, review.code)).toEqual(gone);
      expect(await open(viewer, real.shopCode)).toMatchObject({ shared: true, page: "shown" });
    }
    expect(await open(reviewer, real.shopCode)).toEqual(gone);
    expect(await open(reviewer, review.code)).toMatchObject({
      title: "Sample Café",
      page: "shown",
    });
    expect((await as(reviewer, () => requireCustomer())).userId).toBe(REVIEW_USER_ID);
  });
});

describe("[P5-13] W7: blocks, places, Drops, Featured and the game", () => {
  it("[P5-13] W7: a guessed review listing or seller code names nobody to block, and the other way round", async () => {
    const [sample = ""] = REVIEW_LISTING_IDS;
    expect(await readBlockTarget(customer, { listingId: sample })).toBeNull();
    expect(await readBlockTarget(customer, { sellerCode: REVIEW_SELLER_CODE })).toBeNull();
    expect(await readBlockTarget(reviewer, { listingId: REAL_LISTING })).toBeNull();
    expect(await readBlockTarget(reviewer, { sellerCode: REAL_CODE })).toBeNull();
    expect(await readBlockTarget(customer, { listingId: REAL_LISTING })).toBe(seller);
    expect(await readBlockTarget(reviewer, { listingId: sample })).toBe(REVIEW_SELLER_ID);
    expect(await blockSeller(customer, { listingId: sample })).toEqual({ done: true });
    expect(await blockSeller(reviewer, { sellerCode: REAL_CODE })).toEqual({ done: true });
    expect(await unblockSeller(customer, REVIEW_SELLER_CODE)).toEqual({ done: true });
    expect([...(await db().execute(sql`SELECT 1 FROM user_blocks`))]).toHaveLength(0);
  });

  it("[P5-13] W7: near me, Today's Drops, Featured and a shop's own offers", async () => {
    const [day] = await db().execute<{ ends: string }>(
      sql`SELECT public.offer_local_date_end(now())::text AS ends`,
    );
    const drop = {
      kind: "daily_drop",
      startsAt: new Date(),
      endsAt: new Date(day?.ends ?? ""),
    } as const;
    offer.realDrop = await makeOffer(real.id, drop);
    offer.reviewDrop = await makeOffer(REVIEW_SHOP_ID, drop);
    const now = new Date(Date.now() + 1000);
    const query = { countries: ["GB"] as const, search: null, category: null, after: null };
    const seen = async (viewer: CustomerScope | null) => {
      const lists = [
        (await loadNearMe(viewer, HERE, query, now)).cards,
        await loadDrops(viewer, ["GB"], now),
        await loadFeatured(viewer, ["GB"], now),
        await loadShopOffers(viewer, real.id, now),
        await loadShopOffers(viewer, REVIEW_SHOP_ID, now),
      ];
      return lists.map((cards) => [...new Set(cards.map((c) => c.shopId))]);
    };
    await bumpOffersFeed(cacheRedis()); // a visitor's lists are cached
    for (const viewer of [null, customer]) {
      expect(await seen(viewer)).toEqual([[real.id], [real.id], [real.id], [real.id], []]);
      expect(await loadOfferDetail(viewer, offer.reviewDrop, now)).toBeNull();
    }
    const own = [REVIEW_SHOP_ID];
    expect(await seen(reviewer)).toEqual([own, own, own, [], own]);
    expect(await loadOfferDetail(reviewer, offer.realDrop, now)).toBeNull();
    expect((await loadTodaysOffer(REVIEW_SHOP_ID, now, reviewer))?.id).toBe(offer.reviewDrop);
    expect(await loadTodaysOffer(REVIEW_SHOP_ID, now)).toBeNull();
  });

  it("[P5-13] W7: Market listings near a place", async () => {
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`UPDATE listings
        SET area_district = 'NW1', area_point = ST_SetSRID(ST_MakePoint(${HERE.lng}, ${HERE.lat}), 4326)::geography`);
    });
    const near = async (viewer: CustomerScope | null) =>
      (await loadNearListings(viewer, HERE, { search: null, category: null, cursor: null })).cards
        .map((c) => c.id)
        .sort();
    for (const viewer of [null, customer]) expect(await near(viewer)).toEqual([REAL_LISTING]);
    expect(await near(reviewer)).toEqual([...REVIEW_LISTING_IDS].sort());
  });

  it("[P5-13] W7: the game's shops and boards", async () => {
    expect(await loadGameShops(customer)).toEqual([]);
    expect((await loadGameShops(reviewer)).map((s) => s.shopId)).toEqual([REVIEW_SHOP_ID]);
    const week = boardWeek(new Date());
    expect(await readGameBoard(reviewer, REVIEW_SHOP_ID, week)).toEqual([]);
    await expect(readGameBoard(reviewer, real.id, week)).rejects.toThrow();
    await expect(readGameBoard(customer, REVIEW_SHOP_ID, week)).rejects.toThrow();
  });
});

describe("[P5-13] W7: the database's own answers, without the app's filters", () => {
  it("[P5-13] W7: definers that answer for a shop or offer by its id", async () => {
    const ask = (scope: CustomerScope | typeof VISITOR) =>
      withScope(scope, async (q) => {
        const shopIds = `{${real.id},${REVIEW_SHOP_ID}}`;
        const offerIds = `{${offer.real},${offer.review}}`;
        const hours = await q.execute<{ shop_id: string }>(
          sql`SELECT shop_id FROM public.shop_happy_hours(${shopIds}::uuid[], now())`,
        );
        const banners = await q.execute<{ offer_id: string }>(
          sql`SELECT offer_id FROM public.offer_banner_variants(${offerIds}::uuid[])`,
        );
        const previews = await q.execute<{ id: string }>(
          sql`SELECT s.id FROM unnest(${shopIds}::uuid[]) s(id), public.shop_reward_preview(s.id)`,
        );
        return [
          [...hours].map((r) => r.shop_id),
          [...banners].map((r) => r.offer_id),
          [...previews].map((r) => r.id),
        ];
      });
    for (const scope of [VISITOR, customer])
      expect(await ask(scope)).toEqual([[real.id], [offer.real], [real.id]]);
    expect(await ask(reviewer)).toEqual([[REVIEW_SHOP_ID], [offer.review], [REVIEW_SHOP_ID]]);
  });

  it("[P5-13] W7: every table with a shop_id a customer may read keeps the same wall", async () => {
    const tables = [
      ...(await db().execute<{ t: string }>(sql`SELECT c.relname AS t
        FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.attname = 'shop_id'
          AND has_column_privilege('moz_app', c.oid, a.attnum, 'SELECT')
        ORDER BY 1`)),
    ].map((r) => r.t);
    expect(tables).toEqual(expect.arrayContaining(["shop_hours", "shop_closures", "offers"]));
    for (const shopId of [real.id, REVIEW_SHOP_ID]) {
      await db().execute(sql`INSERT INTO shop_hours (id, shop_id, weekday, opens, closes)
        VALUES (${newId()}, ${shopId}, 1, '09:00', '17:00')`);
      await db().execute(sql`INSERT INTO shop_closures (id, shop_id, date)
        VALUES (${newId()}, ${shopId}, current_date)`);
    }
    const leaks: string[] = [];
    for (const table of tables)
      for (const [who, scope] of [
        ["visitor", VISITOR],
        ["customer", customer],
        ["reviewer", reviewer],
      ] as const) {
        const [row] = await withScope(scope, (q) =>
          q.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}
            WHERE (shop_id = ${REVIEW_SHOP_ID}) <> ${who === "reviewer"}`),
        );
        if (row?.n !== 0) leaks.push(`${who}: ${table}`);
      }
    expect(leaks).toEqual([]);
  });
});
