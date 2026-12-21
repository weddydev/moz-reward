/**
 * Marketplace reads (P4-01 step E, plan §4, §9): the buyer's feed, search, near me, detail, similar nearby and the
 * seller profile. Client-safe and pure: page sizes, the search text, the near-me district and the seller's name.
 */
import type { Currency } from "@/lib/money";
import { normalisePostcode } from "@/lib/postcode";
import { capital, type SellerType } from "./listing-fields";

/** Cards per page (keyset pagination). */
export const MARKET_PAGE_SIZE = 24;
/** Shorter searches skip the trigram search and show the whole feed (trigrams need 3 characters). */
export const MARKET_SEARCH_MIN = 3;
export const MARKET_SEARCH_MAX = 80;
/** Near me: listings whose district centre is within this distance of the buyer's district centre. */
export const NEAR_RADIUS_M = 25_000;
/** "Similar nearby" on a listing's page. */
export const SIMILAR_MAX = 6;
/** A seller has at most 3 live listings; the profile reads a few more in case of a race. */
export const SELLER_LISTINGS_MAX = 12;

/** Control, format (zero-width, bidi) characters: never part of a search. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/** The search text as the query uses it, or null for no search (empty or under 3 characters). */
export function normaliseMarketSearch(input: string | null | undefined): string | null {
  if (!input) return null;
  const text = Array.from(
    input.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim(),
  )
    .slice(0, MARKET_SEARCH_MAX)
    .join("")
    .trim();
  return Array.from(text).length >= MARKET_SEARCH_MIN ? text : null;
}

const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/;

/**
 * Near me (plan §4, §9 MUST 5): the buyer types a postcode district or a full postcode; only its district is ever
 * looked up. Null when it is neither.
 */
export function nearDistrict(input: string): string | null {
  const compact = input.normalize("NFKC").replace(/\s+/g, "").toUpperCase();
  if (DISTRICT.test(compact)) return compact;
  const full = normalisePostcode(compact);
  return full ? (full.split(" ")[0] ?? null) : null;
}

/** What the database gives of a seller's name: the first word and the next word's first letter, nothing more. */
export type SellerNameParts = { firstName: string | null; initial: string | null };

/** The name a card shows (PRODUCT §13): the business name for a Business listing, else "Ayesha K.". */
export function sellerName(
  s: SellerNameParts & { sellerType: SellerType; businessName: string | null },
): string {
  if (s.sellerType === "business" && s.businessName) return s.businessName;
  if (!s.firstName) return "Seller";
  const initial = s.initial ? Array.from(s.initial)[0]?.toLocaleUpperCase("en-GB") : undefined;
  return initial ? `${capital(s.firstName)} ${initial}.` : capital(s.firstName);
}

/** The profile's name and type: those of the seller's newest live listing (listings newest first). */
export function sellerProfileName(
  person: SellerNameParts,
  newestFirst: readonly { sellerType: SellerType; businessName: string | null }[],
): { name: string; sellerType: SellerType } {
  const newest = newestFirst[0];
  const sellerType = newest?.sellerType ?? "private";
  return {
    name: sellerName({ ...person, sellerType, businessName: newest?.businessName ?? null }),
    sellerType,
  };
}

/** A listing's photo as a card or the gallery shows it (the public copy on `cdn.`). */
export type ListingPhoto = { url: string; srcSet: string; width: number; height: number };

/** One listing in the feed, search, near me, similar nearby or a seller's profile. */
export type ListingCard = {
  id: string;
  title: string;
  pricePence: number;
  /** DI-03: the listing's own currency (none, on a page cached before it: pounds). */
  currency?: Currency;
  category: string;
  areaLabel: string;
  sellerType: SellerType;
  sellerName: string;
  postedAt: string;
  expiresAt: string;
  /** Whole metres from the buyer's district centre (near me and similar nearby only). */
  distanceM: number | null;
  photo: ListingPhoto | null;
};

/** One page; `next` is an opaque cursor for the next page, or null at the end. */
export type ListingPage = { cards: ListingCard[]; next: string | null };

/** Still live at `now` (a cached page is checked again at read time, plan §9). */
export const isLive = (card: { expiresAt: string }, now: number): boolean =>
  Date.parse(card.expiresAt) > now;
