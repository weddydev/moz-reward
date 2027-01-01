import "server-only";

/**
 * W7 (C-327, `docs/plans/review-account.md`): Google Play's review account. Migration 0169 creates and seals these
 * rows (`review_account_ensure()`): the review customer, a review seller that never signs in (A1) and the review shop
 * the customer belongs to. Compile-time constants, like `synthetic-account.ts`: never read from env or arguments, so
 * nothing can point the review sign-in at another account (A2: the mint function takes no user id).
 */
export const REVIEW_USER_ID = "e7e1e400-0000-4000-8000-000000000001";
export const REVIEW_EMAIL = "play-review@mozrewards.invalid";

/** The sealed seller of the three sample Market listings only the review account sees (A1). No session, ever. */
export const REVIEW_SELLER_ID = "e7e1e400-0000-4000-8000-000000000002";
export const REVIEW_SELLER_EMAIL = "play-review-seller@mozrewards.invalid";

/** The seller's Market code and its three sample listings (`review_listings_ensure()`, always these ids). */
export const REVIEW_SELLER_CODE = "prvw00000002";
export const REVIEW_LISTING_IDS: readonly string[] = [
  "e7e1e400-0000-4000-8000-000000000011",
  "e7e1e400-0000-4000-8000-000000000012",
  "e7e1e400-0000-4000-8000-000000000013",
];

/** The made-up café the review account belongs to; no staff, no other member, no billing, never in others' lists. */
export const REVIEW_SHOP_ID = "e7e1e400-0000-4000-8000-000000000003";
/** Its code (`review_account_ensure()`): `/s/PRVWSH` opens for the review account and is a 404 for everybody else. */
export const REVIEW_SHOP_CODE = "PRVWSH";

/** Both review users: the filters that keep them out of counts and lists (A7) take this set. */
export const REVIEW_USER_IDS: readonly string[] = [REVIEW_USER_ID, REVIEW_SELLER_ID];

/**
 * A review session is refused this long after it was created, whatever Better Auth's refresh says (W1, A2; the same
 * walls as `SYNTHETIC_SESSION_MAX_MS`).
 */
export const REVIEW_SESSION_MAX_MS = 2 * 60 * 60 * 1000;
