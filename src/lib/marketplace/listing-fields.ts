/**
 * Listing field limits and labels (P4-01, PRODUCT §13). Client-safe, no validators with heavy dependencies: the
 * create form imports these; the server's schema (`./listing`) enforces them, and the database CHECKs repeat them.
 */

export const TITLE_MAX = 70;
export const DESCRIPTION_MAX = 1_000;
export const LISTING_PHOTOS_MAX = 5;
/** £100,000: the largest price a listing may ask (DECISIONS 10 Dec "P4-01 price cap"). */
export const PRICE_MAX_PENCE = 10_000_000;
export const BUSINESS_NAME_MAX = 80;
export const BUSINESS_ADDRESS_MAX = 200;
/** Active (live or held for review, unexpired) listings one customer may have at once (SECURITY §6). */
export const ACTIVE_LISTINGS_MAX = 3;
/** New listings per customer per UK day (SECURITY §6). */
export const LISTINGS_PER_DAY = 10;
/** A listing runs this long, and a renew restarts it (PRODUCT §13). */
export const LISTING_DAYS = 30;

/** Stored listing states (plan §1, §9 MUST 3): only the guard trigger decides `status` on insert. */
export const LISTING_STATUSES = ["pending_review", "active", "sold", "ended", "removed"] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

export const SELLER_TYPES = ["private", "business"] as const;
export type SellerType = (typeof SELLER_TYPES)[number];

const pounds = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const poundsAndPence = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
});

/** "Free" for 0, "£120" for whole pounds, "£12.50" otherwise. */
export function priceLabel(pence: number): string {
  if (pence === 0) return "Free";
  return pence % 100 === 0 ? pounds.format(pence / 100) : poundsAndPence.format(pence / 100);
}

/** The word with its first letter in upper case (UK locale). */
export const capital = (word: string): string => {
  const [first = "", ...rest] = Array.from(word);
  return first.toLocaleUpperCase("en-GB") + rest.join("");
};

/**
 * The name a listing shows for its seller (PRODUCT §13): the business name for a Business seller, else the first name
 * and the initial of the next word ("Ayesha K."). The full name never leaves the server.
 */
export function sellerDisplayName(s: { fullName: string; businessName: string | null }): string {
  if (s.businessName) return s.businessName;
  const words = s.fullName.normalize("NFC").trim().split(/\s+/u).filter(Boolean);
  const [first, second] = words;
  if (!first) return "Seller";
  const initial = second ? Array.from(second)[0]?.toLocaleUpperCase("en-GB") : undefined;
  return initial ? `${capital(first)} ${initial}.` : capital(first);
}
