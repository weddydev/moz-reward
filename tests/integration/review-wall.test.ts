import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { ShopCode } from "@/lib/brand";
import { newId } from "@/lib/id";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_CODE,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
} from "@/server/auth/review-account";
import { type CustomerScope, mintAdminScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { offers, shops } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { readFeed } from "@/server/repos/offers-feed";
import { findActiveShopName, readShopLanding } from "@/server/repos/shops";
import { listedShopCodes } from "@/server/repos/sitemap";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import {
  loadListingDetail,
  loadMarketFeed,
  loadSellerProfile,
} from "@/server/services/listing-reads";
import { loadOfferDetail } from "@/server/services/offers-feed";
import { ensureReviewAccount } from "@/server/testing/review";
import {
  makeAdmin,
  makeCustomerProfile,
  makeOffer,
  makeShop,
  makeUser,
} from "../fixtures/factories";
import { truncateAll } from "../support/db";

/** W7 part 4b (C-327, docs/plans/review-account.md W4, A7): the review rows and everyone else's never meet. */
const REAL_CODE = "aaaa00000001";
const REAL_LISTING = "0198a000-0000-7000-8000-000000000001";
let customer: CustomerScope;
let reviewer: CustomerScope;
let real: Awaited<ReturnType<typeof makeShop>>;
let realOffer = "";
let reviewOffer = "";

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  const [user, seller] = [await makeUser(), await makeUser()];
  await makeCustomerProfile(user.id);
  await makeCustomerProfile(seller.id);
  customer = mintCustomerScope({ userId: user.id });
  reviewer = mintCustomerScope({ userId: REVIEW_USER_ID });
  real = await makeShop();
  realOffer = await makeOffer(real.id);
  reviewOffer = await makeOffer(REVIEW_SHOP_ID);
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code) VALUES (${seller.id}, ${REAL_CODE})`,
  );
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
      seller_type, expires_at, currency)
    VALUES (${REAL_LISTING}, ${seller.id}, 'active', 'Sample: real lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
      now() + interval '30 days', 'GBP')`);
  await bumpMarketFeed(); // rows written past the service: a visitor's page is cached for 60 s, across test files too
});

const marketIds = async (viewer: CustomerScope | null, search: string | null) =>
  (await loadMarketFeed(viewer, { search, category: null, cursor: null })).cards
    .map((c) => c.id)
    .sort();

describe("[P5-13] W7: the review account's Market, offers and shops are its own", () => {
  it("[P5-13] W7: Market feed, search, listing and seller pages", async () => {
    for (const viewer of [null, customer]) {
      expect(await marketIds(viewer, null)).toEqual([REAL_LISTING]);
      expect(await marketIds(viewer, "sample")).toEqual([REAL_LISTING]);
      expect(await loadListingDetail(viewer, REVIEW_LISTING_IDS[0] ?? "")).toBeNull();
      expect(await loadSellerProfile(viewer, REVIEW_SELLER_CODE)).toBeNull();
    }
    const samples = [...REVIEW_LISTING_IDS].sort();
    expect(await marketIds(reviewer, null)).toEqual(samples);
    expect(await marketIds(reviewer, "sample")).toEqual(samples);
    expect(await loadListingDetail(reviewer, REAL_LISTING)).toBeNull();
    expect(await loadSellerProfile(reviewer, REAL_CODE)).toBeNull();
    expect((await loadSellerProfile(reviewer, REVIEW_SELLER_CODE))?.listings).toHaveLength(3);
    const detail = await loadListingDetail(reviewer, REVIEW_LISTING_IDS[0] ?? "");
    expect(detail?.kind).toBe("live");
  });

  it("[P5-13] W7: the offers feed and offer pages", async () => {
    const now = new Date();
    // The reviewer is 18+ by the seed, which opens no other shop's 18+ offer.
    const adultOffer = await makeOffer(real.id, { ageRestricted: true });
    const ids = async (scope: CustomerScope) =>
      (await readFeed(scope, { now, limit: 20, countries: ["IN"] })).map((o) => o.id);
    const all = async (scope: CustomerScope) =>
      (await readFeed(scope, { now, limit: 20 })).map((o) => o.id);
    expect(await all(customer)).toEqual([realOffer]);
    expect(await ids(customer)).toEqual([]);
    expect(await ids(reviewer)).toEqual([reviewOffer]); // whatever country the reviewer sits in
    for (const viewer of [null, customer])
      expect(await loadOfferDetail(viewer, reviewOffer, now)).toBeNull();
    for (const id of [realOffer, adultOffer])
      expect(await loadOfferDetail(reviewer, id, now)).toBeNull();
  });

  it("[P5-13] W7: the sitemap, the public shop page and the sign-in page's shop name", async () => {
    expect(await listedShopCodes()).toEqual([real.shopCode]);
    expect(await findActiveShopName("PRVWSH")).toBeNull();
    expect((await readShopLanding("PRVWSH" as ShopCode, "2027-01-01")).kind).toBe("none");
  });

  it("[P5-13] W7: the database says the same for a read without the filter, admins included", async () => {
    const admin = await makeUser();
    await makeAdmin(admin.id, "owner");
    const adminScope = mintAdminScope({ userId: admin.id, role: "owner" });
    const seen = (scope: CustomerScope | typeof adminScope) =>
      withScope(scope, async (q) => ({
        shops: (await q.select({ id: shops.id }).from(shops)).map((r) => r.id),
        offers: (await q.select({ id: offers.id }).from(offers)).map((r) => r.id),
      }));
    expect(await seen(customer)).toEqual({ shops: [real.id], offers: [realOffer] });
    expect(await seen(adminScope)).toEqual({ shops: [real.id], offers: [realOffer] });
    expect(await seen(reviewer)).toEqual({ shops: [REVIEW_SHOP_ID], offers: [reviewOffer] });
  });

  it("[P5-13] W7: the admin Overview's numbers are the same with and without the review rows", async () => {
    const admin = await makeUser();
    await makeAdmin(admin.id, "owner");
    const scope = mintAdminScope({ userId: admin.id, role: "owner" });
    const overview = async () =>
      [...(await withScope(scope, (q) => q.execute(sql`SELECT public.admin_overview() AS o`)))][0];
    const item = (subject: string | null) =>
      db()
        .execute(sql`INSERT INTO moderation_items (id, kind, target_id, subject_user_id, source, status, sla_due_at)
        VALUES (${newId()}, 'listing', ${newId()}, ${subject}, 'report', 'open', now() - interval '1 hour')`);
    await item(null); // an item whose person is gone still counts
    const before = await overview();
    expect(before).toMatchObject({
      o: { kpis: { shopsActive: 1, members: 2 }, moderationOpen: 1, moderationBreached: 1 },
    });
    await item(REVIEW_USER_ID);
    await db().execute(sql`INSERT INTO ledger_entries
        (id, membership_id, shop_id, type, points, idempotency_key)
      SELECT ${newId()}, m.id, m.shop_id, 'earn', 100, ${newId()}
        FROM memberships m WHERE m.shop_id = ${REVIEW_SHOP_ID}`);
    expect(await overview()).toEqual(before);
  });
});
