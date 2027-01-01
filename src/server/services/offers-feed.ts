import "server-only";
import type { CountryCode } from "@/lib/countries";
import { inWindow } from "@/lib/featured-slots";
import type { LngLat } from "@/lib/geo";
import { hasWindows } from "@/lib/loyalty/happy-hour";
import {
  FEED_PAGE_SIZE,
  type FeedBanner,
  type FeedCategory,
  type FeedCursor,
  type FeedPage,
  type FeaturedCard,
  isRunning,
  type OfferCard,
  STRIP_SIZE,
} from "@/lib/offers/feed";
import type { UploadVariant } from "@/lib/uploads";
import { displayVariant } from "@/lib/uploads";
import { type CustomerScope, publicScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { publicImageUrl } from "@/server/images/cdn";
import {
  type FeedFilter,
  type FeedRow,
  type FeaturedRow,
  type FeedScope,
  readFeatured,
  readFeaturedSlot,
  readFeed,
  readSavedIds,
  readShopHappyHours,
  setSaved,
} from "@/server/repos/offers-feed";
import { escapeLike } from "./customer-search";
import { cachedFeed } from "./offers-feed-cache";

/**
 * The offers feed for a viewer (P3-05, plan §3). `null` = a visitor: anonymous data from redis-cache (60 s). A
 * signed-in customer reads the database directly (their audience, 18+ and bookmarks are personal). End times are
 * checked again after every read, cached or not.
 */
export type Viewer = CustomerScope | null;

/** Saved offers shown at once (the newest). */
const SAVED_MAX = 60;

const VISITOR = publicScope("P3-05: the public offers feed (live offers for everyone)");
const scopeOf = (viewer: Viewer): FeedScope => viewer ?? VISITOR;

function bannerOf(variants: UploadVariant[]): FeedBanner | null {
  const best = displayVariant(variants);
  if (!best) return null;
  const srcSet = variants
    .filter((v) => v.format === best.format)
    .sort((a, b) => a.width - b.width)
    .map((v) => `${publicImageUrl(v.key)} ${String(v.width)}w`)
    .join(", ");
  return { url: publicImageUrl(best.key), srcSet };
}

const toCard = (r: FeedRow): OfferCard => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  startsAt: r.startsAt.toISOString(),
  endsAt: r.endsAt.toISOString(),
  shopId: r.shopId,
  shopCode: r.shopCode,
  shopName: r.shopName,
  shopLogoUrl: r.shopLogoUrl,
  town: r.town,
  ...(r.country === "GB" ? {} : { country: r.country }),
  distanceM: r.distanceM,
  soldOut: r.soldOut,
  banner: bannerOf(r.variants),
});

/**
 * P3-09: each card with its shop's happy hours in force at `now` (one definer call for the page's shops), before the
 * cards are cached; only windows that can apply travel (none, or paused, read as null).
 */
async function withHappyHours<C extends OfferCard>(
  viewer: Viewer,
  cards: C[],
  now: Date,
): Promise<C[]> {
  if (cards.length === 0) return cards;
  const byShop = await readShopHappyHours(
    scopeOf(viewer),
    cards.map((c) => c.shopId),
    now,
  );
  return cards.map((c) => {
    const h = byShop.get(c.shopId);
    return { ...c, happyHours: hasWindows(h) ? h : null };
  });
}

const running = (cards: OfferCard[], now: Date): OfferCard[] =>
  cards.filter((c) => isRunning(c, now.getTime()));

const pageOf = (rows: FeedRow[], size: number): FeedPage => ({
  cards: rows.slice(0, size).map(toCard),
  next: rows.length > size ? (rows[size - 1]?.cursor ?? null) : null,
});

/**
 * IC-2: the countries a read covers, always checked by the caller: the page's one, or every country that is on. The
 * cache key names them in one fixed order, never what a request sent.
 */
export type Countries = readonly CountryCode[];
const countriesKey = (countries: Countries): string => [...countries].sort().join(",");

export type FeedQuery = {
  countries: Countries;
  search: string | null;
  category: FeedCategory | null;
  after: FeedCursor | null;
};

const filterOf = (query: FeedQuery, now: Date): FeedFilter => ({
  now,
  limit: FEED_PAGE_SIZE + 1,
  pattern: query.search ? `%${escapeLike(query.search)}%` : null,
  category: query.category,
  countries: query.countries,
  after: query.after,
});

/** One page of the feed, newest first. */
export async function loadFeed(
  viewer: Viewer,
  query: FeedQuery,
  now: Date = new Date(),
): Promise<FeedPage> {
  const load = async (): Promise<FeedPage> => {
    const page = pageOf(await readFeed(scopeOf(viewer), filterOf(query, now)), FEED_PAGE_SIZE);
    return { ...page, cards: await withHappyHours(viewer, page.cards, now) };
  };
  const page = viewer
    ? await load()
    : await cachedFeed(
        {
          kind: "feed",
          countries: countriesKey(query.countries),
          search: query.search?.toLowerCase() ?? null,
          category: query.category,
          after: query.after ? `${query.after.n}:${query.after.id}` : null,
        },
        load,
      );
  return { ...page, cards: running(page.cards, now) };
}

/** Offers within 5 km, nearest first. Never cached; the position lives only in this call's query. */
export async function loadNearMe(
  viewer: Viewer,
  near: LngLat,
  query: FeedQuery,
  now: Date = new Date(),
): Promise<FeedPage> {
  let page: FeedPage;
  try {
    page = pageOf(
      await readFeed(scopeOf(viewer), { ...filterOf(query, now), near }),
      FEED_PAGE_SIZE,
    );
  } catch (err) {
    // A driver error carries the bound parameters (the position): only its code may travel further.
    throw new Error(`near me query failed (${pgError(err).code ?? "no code"})`);
  }
  return { ...page, cards: await withHappyHours(viewer, page.cards, now) };
}

async function strip(
  viewer: Viewer,
  key: Record<string, string | null>,
  read: () => Promise<FeedRow[]>,
  now: Date,
): Promise<OfferCard[]> {
  const load = async (): Promise<OfferCard[]> =>
    withHappyHours(viewer, (await read()).map(toCard), now);
  return running(viewer ? await load() : await cachedFeed(key, load), now);
}

/** Today's Drops, newest first. */
export const loadDrops = (
  viewer: Viewer,
  countries: Countries,
  now: Date = new Date(),
): Promise<OfferCard[]> =>
  strip(
    viewer,
    { kind: "drops", countries: countriesKey(countries) },
    () => readFeed(scopeOf(viewer), { now, limit: STRIP_SIZE, kind: "daily_drop", countries }),
    now,
  );

const toFeatured = (r: FeaturedRow): FeaturedCard => ({
  ...toCard(r),
  slot: { startsAt: r.slot.startsAt.toISOString(), endsAt: r.slot.endsAt.toISOString() },
});

/**
 * The Featured block: at most 3 (never a restricted shop, C-138). Each card's slot is checked again at this render
 * (P3-13), so a visitor's cached block drops a shop at its slot's end, not up to 60 s later.
 */
export async function loadFeatured(
  viewer: Viewer,
  countries: Countries,
  now: Date = new Date(),
): Promise<FeaturedCard[]> {
  const load = async (): Promise<FeaturedCard[]> =>
    withHappyHours(
      viewer,
      (await readFeatured(scopeOf(viewer), countries, now)).map(toFeatured),
      now,
    );
  const cards = viewer
    ? await load()
    : await cachedFeed({ kind: "featured", countries: countriesKey(countries) }, load);
  return cards.filter((c) => isRunning(c, now.getTime()) && inWindow(c.slot, now.getTime()));
}

/** A shop's running offers: the shop page's carousel (C-74) and the landing's "Today's offer". */
export const loadShopOffers = (
  viewer: Viewer,
  shopId: string,
  now: Date = new Date(),
): Promise<OfferCard[]> =>
  strip(
    viewer,
    { kind: "shop", shopId },
    () => readFeed(scopeOf(viewer), { now, limit: STRIP_SIZE, shopId }),
    now,
  );

/**
 * The landing's one offer: today's Drop if there is one, else the newest (visitor rule: its page is shared; only the
 * review account, whose shop no visitor sees, passes itself: W7).
 */
export async function loadTodaysOffer(
  shopId: string,
  now: Date = new Date(),
  viewer: Viewer = null,
): Promise<OfferCard | null> {
  const cards = await loadShopOffers(viewer, shopId, now);
  return cards.find((c) => c.kind === "daily_drop") ?? cards[0] ?? null;
}

export type OfferDetail = OfferCard & {
  /** The shop is in a running Featured slot now (P3-13): the page shows the "Featured" label. */
  featured: boolean;
  description: string;
  terms: string | null;
  claimsPerCustomer: number;
  stockLimit: number | null;
  more: OfferCard[];
};

/** One offer, or null for anything this viewer can't have (unknown, over, removed, 18+, not their audience). */
export async function loadOfferDetail(
  viewer: Viewer,
  offerId: string,
  now: Date = new Date(),
): Promise<OfferDetail | null> {
  const [row] = await readFeed(scopeOf(viewer), { now, limit: 1, offerId });
  if (!row) return null;
  const [more, slot, [card]] = await Promise.all([
    readFeed(scopeOf(viewer), { now, limit: 6, shopId: row.shopId, excludeOfferId: row.id }),
    readFeaturedSlot(scopeOf(viewer), row.shopId, now),
    withHappyHours(viewer, [toCard(row)], now),
  ]);
  return {
    ...(card ?? toCard(row)),
    featured: slot !== null && inWindow(slot, now.getTime()),
    description: row.description,
    terms: row.terms,
    claimsPerCustomer: row.claimsPerCustomer,
    stockLimit: row.stockLimit,
    // Same shop, so the same happy hours (P3-D close QA Q8: the "More from" cards showed no badge).
    more: more.map((r) => ({ ...toCard(r), happyHours: card?.happyHours ?? null })),
  };
}

export const loadSavedIds = (viewer: Viewer, cards: OfferCard[]): Promise<string[]> =>
  viewer ? readSavedIds(viewer, [...new Set(cards.map((c) => c.id))]) : Promise.resolve([]);

/** The customer's saved offers that are still running, the soonest to end first. */
export async function loadSavedOffers(
  scope: CustomerScope,
  now: Date = new Date(),
): Promise<OfferCard[]> {
  const rows = await readFeed(scope, { now, limit: SAVED_MAX, saved: true });
  return withHappyHours(
    scope,
    rows.sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime()).map(toCard),
    now,
  );
}

export async function saveOffer(
  scope: CustomerScope,
  input: { offerId: string; saved: boolean },
): Promise<{ saved: boolean }> {
  try {
    await setSaved(scope, input.offerId, input.saved);
  } catch (err) {
    const { code } = pgError(err);
    // RLS refuses an offer the customer can't read; the same answer as an unknown one.
    if (code === PG.FOREIGN_KEY_VIOLATION || code === PG.INSUFFICIENT_PRIVILEGE)
      throw new AppError("NOT_FOUND");
    throw err;
  }
  return { saved: input.saved };
}
