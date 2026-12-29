/**
 * The offers feed's rules (P3-05, PRODUCT §8; plan `docs/phases/P3-05-plan.md` §3–4). Pure and client-safe: search
 * text, category groups, cursors and the card the server sends.
 */
import type { LngLat } from "@/lib/geo";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import type { ShopCategory } from "@/lib/shop-categories";
import type { OfferKind } from "./rules";

export const FEED_PAGE_SIZE = 20;
/** Today's Drops strip and a shop's carousel. */
export const STRIP_SIZE = 12;
export const FEATURED_MAX = 3;
/** The words on every paid place (COMPLIANCE §6; IC-4): a customer reads that it is an advert. */
export const FEATURED_LABEL = "Featured · Ad";
export const NEAR_RADIUS_M = 5_000;
/** Shorter text can't use the trigram index. */
export const SEARCH_MIN = 3;
export const SEARCH_MAX = 60;

/** The chips: each groups the shop categories a customer would look for together. */
export const FEED_CATEGORIES = {
  cafes: { label: "Cafés", keys: ["cafe", "coffee-shop", "bakery"] },
  restaurants: { label: "Restaurants", keys: ["restaurant", "takeaway"] },
  pubs: { label: "Pubs & bars", keys: ["pub", "bar"] },
  beauty: { label: "Beauty", keys: ["barber", "salon", "beauty-salon", "beauty"] },
  shops: { label: "Shops", keys: ["grocer", "convenience", "retail"] },
  other: { label: "Other", keys: ["other"] },
} as const satisfies Record<string, { label: string; keys: readonly ShopCategory[] }>;
export type FeedCategory = keyof typeof FEED_CATEGORIES;

export const isFeedCategory = (v: unknown): v is FeedCategory =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(FEED_CATEGORIES, v);

/** Every category key named by a chip but "Other", which also takes older and admin-set keys. */
export const namedCategoryKeys = (): string[] =>
  Object.entries(FEED_CATEGORIES)
    .filter(([key]) => key !== "other")
    .flatMap(([, c]) => [...c.keys]);

/** Control characters out (Postgres refuses NUL), trimmed, single-spaced, `SEARCH_MIN`–`SEARCH_MAX` characters; shorter → null (no search). */
export function normaliseSearch(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = Array.from(raw.replace(/[\p{Cc}\s]+/gu, " ").trim())
    .slice(0, SEARCH_MAX)
    .join("")
    .trim();
  return Array.from(text).length < SEARCH_MIN ? null : text;
}

/**
 * Where a page starts: the last row's sort value (feed: start in epoch microseconds; near me: whole metres) and
 * its id. Sent back by the client, so the server validates the shape.
 */
export type FeedCursor = { n: string; id: string };

export type FeedBanner = { url: string; srcSet: string };

/** One offer as a customer sees it. Times are ISO strings (cached as JSON, sent to the client). */
export type OfferCard = {
  id: string;
  kind: OfferKind;
  title: string;
  startsAt: string;
  /** Exclusive. */
  endsAt: string;
  shopId: string;
  shopCode: string;
  shopName: string;
  shopLogoUrl: string | null;
  town: string | null;
  /** DI-03: the shop's country when it isn't the UK (absent = UK): the card's dates are on that clock. */
  country?: string;
  /** Near me only. */
  distanceM: number | null;
  /** Its stock limit is reached: shown as "All claimed". */
  soldOut: boolean;
  banner: FeedBanner | null;
  /**
   * P3-09: the shop's happy hours in force when the card was read (the badge re-checks the time at render, so a
   * cached card drops it at the window's end). Absent or null = none.
   */
  happyHours?: HappyHours | null;
};

/**
 * A card of the Featured block with its shop's slot (P3-13): the page checks the slot's window at every render, so a
 * cached card leaves the block at the slot's end, not at the next cache refresh.
 */
export type FeaturedCard = OfferCard & { slot: { startsAt: string; endsAt: string } };

export type FeedPage = { cards: OfferCard[]; next: FeedCursor | null };

/** Running at `nowMs` (checked again wherever a card is shown: cached data may be up to 60 s old). */
export const isRunning = (card: Pick<OfferCard, "startsAt" | "endsAt">, nowMs: number): boolean =>
  Date.parse(card.startsAt) <= nowMs && nowMs < Date.parse(card.endsAt);

/** "350 m" below 1 km (to the nearest 50), else "1.2 km". */
export function distanceLabel(metres: number): string {
  if (metres < 975) return `${String(Math.max(50, Math.round(metres / 50) * 50))} m`;
  return `${(metres / 1_000).toFixed(1)} km`;
}

/** Metres between two points (great circle), worked out in the browser so a position never leaves it. */
export function metresBetween(a: LngLat, b: LngLat): number {
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
