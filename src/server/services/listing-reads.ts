import "server-only";
import type { LngLat } from "@/lib/geo";
import {
  decodeFeedCursor,
  decodeNearCursor,
  encodeFeedCursor,
  encodeNearCursor,
  type FeedCursor,
  type NearCursor,
} from "@/lib/marketplace/cursor";
import {
  isLive,
  type ListingCard,
  type ListingPage,
  type ListingPhoto,
  MARKET_PAGE_SIZE,
  NEAR_RADIUS_M,
  nearDistrict,
  normaliseMarketSearch,
  SELLER_LISTINGS_MAX,
  sellerName,
  sellerProfileName,
  SIMILAR_MAX,
} from "@/lib/marketplace/feed";
import type { ListingStatus, SellerType } from "@/lib/marketplace/listing-fields";
import { displayVariant, publishedListingKey } from "@/lib/uploads";
import { type CustomerScope, publicScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { publicImageUrl } from "@/server/images/cdn";
import { lookupOutcodePrivately } from "@/server/integrations/postcodes";
import {
  deleteOwnBlock,
  insertOwnBlock,
  type ListingCardRow,
  type ListingPhotoRow,
  type MarketReadScope,
  nearListingIds,
  readBlockTarget,
  readListingCards,
  readListingDetail,
  readListingPhotos,
  readListingSellers,
  readListingState,
  readOwnBlocks,
  readSellerByCode,
  searchListingIds,
  type SellerRow,
} from "@/server/repos/listing-reads";
import { readOwnSellerCode } from "@/server/repos/listings";
import { isMarketplaceCategory } from "./content-settings";
import { escapeLike } from "./customer-search";
import { cachedMarketPage } from "./listing-feed-cache";

/**
 * Marketplace reads (P4-01 step E, plan §4, §6, §9): home feed, category, search, near me, listing detail with similar
 * nearby, seller profile; blocks and the Me list. `null` viewer = a visitor: their feed and search pages come from
 * redis-cache (60 s, `cachedMarketPage`) and are checked again for expiry at read time. A signed-in customer always
 * reads the database (their blocks make the pages personal). Near me is never cached, and the buyer's district is
 * never stored, logged, returned or put in a cache key (only the private outcode lookup sees it).
 */
export type MarketViewer = CustomerScope | null;

const VISITOR = publicScope("P4-01: the public marketplace (live listings for everyone)");
const scopeOf = (viewer: MarketViewer): MarketReadScope => viewer ?? VISITOR;

export const MARKET_READ_ERRORS = {
  cursor: "This page has moved on. Reload the Market to start again.",
  searchBusy: "Search is busy just now. Please try again in a moment.",
  blockLimit: "You've blocked as many people as you can. Unblock someone from Me first.",
} as const;

export type MarketQuery = { search: string | null; category: string | null; cursor: string | null };

function photoOf(p: ListingPhotoRow): ListingPhoto | null {
  const best = displayVariant(p.variants);
  if (!best) return null;
  const url = (key: string) => publicImageUrl(publishedListingKey(p.uploadId, key));
  const srcSet = p.variants
    .filter((v) => v.format === best.format)
    .sort((a, b) => a.width - b.width)
    .map((v) => `${url(v.key)} ${String(v.width)}w`)
    .join(", ");
  return { url: url(best.key), srcSet, width: best.width, height: best.height };
}

/**
 * Cards for these rows, in their order, with the first photo and the seller's name. A row whose seller the definer
 * no longer answers for (blocked or erased in between) is dropped.
 */
async function toCards(
  scope: MarketReadScope,
  rows: readonly ListingCardRow[],
  distances?: ReadonlyMap<string, number>,
): Promise<ListingCard[]> {
  if (rows.length === 0) return [];
  const [photos, sellers] = await Promise.all([
    readListingPhotos(
      scope,
      rows.map((r) => r.id),
    ),
    readListingSellers(
      scope,
      rows.map((r) => r.sellerId),
    ),
  ]);
  const cards: ListingCard[] = [];
  for (const r of rows) {
    const seller = sellers.get(r.sellerId);
    if (!seller) continue;
    const first = photos.get(r.id)?.[0];
    cards.push({
      id: r.id,
      title: r.title,
      pricePence: r.pricePence,
      currency: r.currency,
      category: r.category,
      areaLabel: r.areaLabel,
      sellerType: r.sellerType,
      sellerName: sellerName({ ...seller, sellerType: r.sellerType, businessName: r.businessName }),
      postedAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      distanceM: distances?.get(r.id) ?? null,
      photo: first ? photoOf(first) : null,
    });
  }
  return cards;
}

/** Rows read for a page of ids come back in the ids' order. */
const inOrder = (ids: readonly string[], rows: readonly ListingCardRow[]): ListingCardRow[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

function cursorOrThrow<C>(text: string | null, decode: (t: string) => C | null): C | null {
  if (!text) return null;
  const c = decode(text);
  if (!c) throw new AppError("VALIDATION", MARKET_READ_ERRORS.cursor);
  return c;
}

/** A search statement over its time limit (57014) is "busy", not an internal error. */
async function searching<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (pgError(err).code === PG.QUERY_CANCELED)
      throw new AppError("UNAVAILABLE", MARKET_READ_ERRORS.searchBusy);
    throw err;
  }
}

const patternOf = (search: string): string => `%${escapeLike(search)}%`;

/** A category outside the content setting matches nothing (no query, no cache entry). */
async function categoryOf(category: string | null): Promise<string | null | false> {
  if (!category) return null;
  return (await isMarketplaceCategory(category)) ? category : false;
}

/** At most this many pages of hidden listings are passed over in one search. */
const HIDDEN_PAGES_MAX = 5;

async function feedPage(
  scope: MarketReadScope,
  q: { search: string | null; category: string | null; after: FeedCursor | null },
  skips = HIDDEN_PAGES_MAX,
): Promise<ListingPage> {
  if (q.search) {
    const search = q.search;
    const ids = await searching(() =>
      searchListingIds(scope, {
        pattern: patternOf(search),
        category: q.category,
        after: q.after,
        limit: MARKET_PAGE_SIZE + 1,
      }),
    );
    const pageIds = ids.slice(0, MARKET_PAGE_SIZE).map((r) => r.id);
    const rows = await readListingCards(scope, { ids: pageIds, limit: MARKET_PAGE_SIZE });
    const last = ids[MARKET_PAGE_SIZE - 1];
    // IC-4: a page of hidden listings only (not in pounds; the definer still finds them) isn't "nothing found".
    if (rows.length === 0 && ids.length > MARKET_PAGE_SIZE && last && skips > 0)
      return feedPage(scope, { ...q, after: last }, skips - 1);
    return {
      cards: await toCards(scope, inOrder(pageIds, rows)),
      next: ids.length > MARKET_PAGE_SIZE && last ? encodeFeedCursor(last) : null,
    };
  }
  const rows = await readListingCards(scope, {
    category: q.category,
    after: q.after,
    limit: MARKET_PAGE_SIZE + 1,
  });
  const last = rows[MARKET_PAGE_SIZE - 1];
  return {
    cards: await toCards(scope, rows.slice(0, MARKET_PAGE_SIZE)),
    next: rows.length > MARKET_PAGE_SIZE && last ? encodeFeedCursor(last) : null,
  };
}

/** One page of the Market: newest first, optionally one category and a search (3+ characters). */
export async function loadMarketFeed(
  viewer: MarketViewer,
  query: MarketQuery,
  now: Date = new Date(),
): Promise<ListingPage> {
  const after = cursorOrThrow(query.cursor, decodeFeedCursor);
  const search = normaliseMarketSearch(query.search);
  const category = await categoryOf(query.category);
  if (category === false) return { cards: [], next: null };
  const load = () => feedPage(scopeOf(viewer), { search, category, after });
  const page = viewer
    ? await load()
    : await cachedMarketPage(
        {
          kind: "feed",
          search: search?.toLocaleLowerCase("en-GB") ?? null,
          category,
          cursor: query.cursor,
        },
        load,
      );
  return { ...page, cards: page.cards.filter((c) => isLive(c, now.getTime())) };
}

/** Live listings near a district centre, nearest first. Never cached; the centre lives only in this call. */
export async function loadNearListings(
  viewer: MarketViewer,
  centre: LngLat,
  query: MarketQuery,
): Promise<ListingPage> {
  const after = cursorOrThrow(query.cursor, decodeNearCursor);
  const search = normaliseMarketSearch(query.search);
  const category = await categoryOf(query.category);
  if (category === false) return { cards: [], next: null };
  const scope = scopeOf(viewer);
  let ids: { id: string; distanceM: number }[];
  try {
    ids = await searching(() =>
      nearListingIds(scope, {
        centre,
        radiusM: NEAR_RADIUS_M,
        category,
        pattern: search ? patternOf(search) : null,
        after,
        limit: MARKET_PAGE_SIZE + 1,
      }),
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    // A driver error carries the bound parameters (the centre): only its code may travel further.
    throw new Error(`market near me query failed (${pgError(err).code ?? "no code"})`);
  }
  const page = ids.slice(0, MARKET_PAGE_SIZE);
  const rows = await readListingCards(scope, {
    ids: page.map((r) => r.id),
    limit: MARKET_PAGE_SIZE,
  });
  const last = page[MARKET_PAGE_SIZE - 1];
  return {
    cards: await toCards(
      scope,
      inOrder(
        page.map((r) => r.id),
        rows,
      ),
      new Map(page.map((r) => [r.id, r.distanceM])),
    ),
    next:
      ids.length > MARKET_PAGE_SIZE && last
        ? encodeNearCursor({ m: last.distanceM, id: last.id } satisfies NearCursor)
        : null,
  };
}

export type NearAnswer =
  ({ kind: "found" } & ListingPage) | { kind: "invalid" | "not_found" | "unavailable" };

/**
 * Near me from what the buyer typed (a district or a full postcode → its district only): the district's centre from
 * the private lookup (no cache, no log), then the page. Neither the district nor the centre is returned.
 */
export async function findNearListings(
  viewer: MarketViewer,
  place: string,
  query: MarketQuery,
): Promise<NearAnswer> {
  const district = nearDistrict(place);
  if (!district) return { kind: "invalid" };
  const found = await lookupOutcodePrivately(district);
  if (found.kind !== "found") return { kind: found.kind };
  return { kind: "found", ...(await loadNearListings(viewer, found.centre, query)) };
}

export type SellerCard = {
  code: string;
  name: string;
  sellerType: SellerType;
  memberSince: string;
};

export type ListingDetail = ListingCard & {
  description: string;
  status: ListingStatus;
  businessName: string | null;
  businessAddress: string | null;
  photos: ListingPhoto[];
  version: number;
  /** P4-03: the seller hid their number; the card shows that instead of Reveal number. */
  phoneHidden: boolean;
  own: boolean;
};

export type ListingView =
  | {
      kind: "live" | "own";
      listing: ListingDetail;
      seller: SellerCard | null;
      similar: ListingCard[];
    }
  | { kind: "ended" };

/** Same category, nearest first from this listing's district (newest first on equal distances and for a town-only listing); never itself. */
async function similarTo(
  scope: MarketReadScope,
  row: { id: string; category: string; areaPoint: LngLat | null },
): Promise<ListingCard[]> {
  if (!row.areaPoint) {
    const rows = await readListingCards(scope, {
      category: row.category,
      excludeId: row.id,
      limit: SIMILAR_MAX,
    });
    return toCards(scope, rows);
  }
  const ids = (
    await nearListingIds(scope, {
      centre: row.areaPoint,
      radiusM: NEAR_RADIUS_M,
      category: row.category,
      pattern: null,
      after: null,
      limit: SIMILAR_MAX + 1,
    })
  )
    .filter((r) => r.id !== row.id)
    .slice(0, SIMILAR_MAX);
  const rows = await readListingCards(scope, {
    ids: ids.map((r) => r.id),
    limit: SIMILAR_MAX,
  });
  return toCards(
    scope,
    inOrder(
      ids.map((r) => r.id),
      rows,
    ),
    new Map(ids.map((r) => [r.id, r.distanceM])),
  );
}

/**
 * One listing (screen 10). A live one for anyone (blocks both ways and closed seller accounts hide it); the
 * customer's own in any state (`own`, no public photos until it is live); "ended" for a sold, ended or expired one
 * (state only: no photos, seller or contact); null (404) for anything else, pending and removed included.
 */
export async function loadListingDetail(
  viewer: MarketViewer,
  listingId: string,
  now: Date = new Date(),
): Promise<ListingView | null> {
  const scope = scopeOf(viewer);
  const row = await readListingDetail(scope, listingId);
  if (!row)
    return (await readListingState(scope, listingId)) === "ended" ? { kind: "ended" } : null;
  const isLiveRow =
    row.status === "active" && row.expiresAt.getTime() > now.getTime() && row.currency === "GBP";
  const [photos, sellers, similar] = await Promise.all([
    isLiveRow
      ? readListingPhotos(scope, [row.id])
      : Promise.resolve(new Map<string, ListingPhotoRow[]>()),
    isLiveRow
      ? readListingSellers(scope, [row.sellerId])
      : Promise.resolve(new Map<string, SellerRow>()),
    isLiveRow ? similarTo(scope, row) : Promise.resolve<ListingCard[]>([]),
  ]);
  const seller = sellers.get(row.sellerId);
  if (isLiveRow && !seller && !row.own) return null;
  const gallery = (photos.get(row.id) ?? []).flatMap((p) => photoOf(p) ?? []);
  const name = sellerName({
    firstName: seller?.firstName ?? null,
    initial: seller?.initial ?? null,
    sellerType: row.sellerType,
    businessName: row.businessName,
  });
  return {
    kind: isLiveRow ? "live" : "own",
    listing: {
      id: row.id,
      title: row.title,
      pricePence: row.pricePence,
      currency: row.currency,
      category: row.category,
      areaLabel: row.areaLabel,
      sellerType: row.sellerType,
      sellerName: name,
      postedAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      distanceM: null,
      photo: gallery[0] ?? null,
      description: row.description,
      status: row.status,
      businessName: row.sellerType === "business" ? row.businessName : null,
      businessAddress: row.sellerType === "business" ? row.businessAddress : null,
      photos: gallery,
      version: row.version,
      phoneHidden: row.contactPhoneHidden,
      own: row.own,
    },
    seller: seller
      ? {
          code: seller.sellerCode,
          name,
          sellerType: row.sellerType,
          memberSince: seller.memberSince.toISOString(),
        }
      : null,
    similar,
  };
}

const SELLER_CODE = /^[0-9a-hjkmnp-tv-z]{12}$/;

/** `own`: the viewer's own profile (the page shows no Report or Block). */
export type SellerProfile = { seller: SellerCard; listings: ListingCard[]; own: boolean };

/**
 * A seller's profile by their public code (§9 MUST 7): name, type, member since and live listings. Null (404) for an
 * unknown code, a seller with no live listing for this viewer, a block either way, or a closed account: the profile
 * is never a directory of users.
 */
export async function loadSellerProfile(
  viewer: MarketViewer,
  code: string,
): Promise<SellerProfile | null> {
  if (!SELLER_CODE.test(code)) return null;
  const scope = scopeOf(viewer);
  const seller = await readSellerByCode(scope, code);
  if (!seller) return null;
  const rows = await readListingCards(scope, {
    sellerId: seller.sellerId,
    limit: SELLER_LISTINGS_MAX,
  });
  if (rows.length === 0) return null;
  const { name, sellerType } = sellerProfileName(seller, rows);
  return {
    seller: {
      code: seller.sellerCode,
      name,
      sellerType,
      memberSince: seller.memberSince.toISOString(),
    },
    listings: await toCards(scope, rows),
    own: viewer !== null && (await readOwnSellerCode(viewer)) === seller.sellerCode,
  };
}

// ── blocks ───────────────────────────────────────────────────────────────────────────────────────────────

export type BlockRef = { listingId: string } | { sellerCode: string };

/**
 * Block the seller of a listing or a profile (PRODUCT §13): their listings leave the caller's Market, and neither can
 * reveal the other's number (P4-03). The answer is the same whether or not the target exists, was blocked already,
 * or is the caller (§9 MUST 7: no oracle).
 */
export async function blockSeller(scope: CustomerScope, ref: BlockRef): Promise<{ done: true }> {
  const target = await readBlockTarget(scope, ref);
  if (!target) return { done: true };
  try {
    await insertOwnBlock(scope, target);
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.CHECK_VIOLATION && constraint === "user_blocks_limit")
      throw new AppError("LIMIT_REACHED", MARKET_READ_ERRORS.blockLimit);
    // The account went (erased) in between: nothing to block.
    if (code === PG.FOREIGN_KEY_VIOLATION) return { done: true };
    throw err;
  }
  return { done: true };
}

/** Unblock from Me, by the seller's code; the same answer for an unknown code or no block. */
export async function unblockSeller(
  scope: CustomerScope,
  sellerCode: string,
): Promise<{ done: true }> {
  const target = await readBlockTarget(scope, { sellerCode });
  if (target) await deleteOwnBlock(scope, target);
  return { done: true };
}

export type OwnBlock = { sellerCode: string; name: string; blockedAt: string };

/** The caller's blocks for Me, newest first: first name + initial and the date only. */
export async function loadOwnBlocks(scope: CustomerScope): Promise<OwnBlock[]> {
  return (await readOwnBlocks(scope)).map((b) => ({
    sellerCode: b.sellerCode,
    name: sellerName({ ...b, sellerType: "private", businessName: null }),
    blockedAt: b.blockedAt.toISOString(),
  }));
}
