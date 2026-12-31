import "server-only";
import { type AnyColumn, eq, inArray, ne, notInArray, type SQL } from "drizzle-orm";
import { REVIEW_SHOP_ID, REVIEW_USER_ID, REVIEW_USER_IDS } from "@/server/auth/review-account";
import type { Scope } from "@/server/authz/scope";

/**
 * W7 part 4b (C-327, `docs/plans/review-account.md` W4, A7): Google Play's review account sees only the review shop and
 * the review users' listings, and nobody else ever sees those, whether the switch is on or off. Every list that crosses
 * shops or sellers takes one of these; migration 0168 repeats them for moz_app (`shops_review_wall`,
 * `offers_review_wall`, `listing_seller_open`). Plain comparisons with constant ids, so no index is lost.
 */
export const isReviewer = (scope: Scope): boolean =>
  scope.kind === "customer" && scope.userId === REVIEW_USER_ID;

/** The shop is one this viewer may see. */
export const shopOnViewersSide = (shopId: AnyColumn, scope: Scope): SQL =>
  isReviewer(scope) ? eq(shopId, REVIEW_SHOP_ID) : ne(shopId, REVIEW_SHOP_ID);

/** The Market seller is one this viewer may see. */
export const sellerOnViewersSide = (sellerId: AnyColumn, scope: Scope): SQL =>
  isReviewer(scope)
    ? inArray(sellerId, [...REVIEW_USER_IDS])
    : notInArray(sellerId, [...REVIEW_USER_IDS]);
