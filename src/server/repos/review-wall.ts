import "server-only";
import { type AnyColumn, eq, inArray, ne, notInArray, type SQL, sql } from "drizzle-orm";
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

/** The account is not one of the two review users: for the admin lookup, whose account page still opens by its link. */
export const notReviewUser = (userId: AnyColumn): SQL => notInArray(userId, [...REVIEW_USER_IDS]);

/**
 * Keeps a moderation item (`i`) unless it is a review user's and harmless: an open report or listing without a held word
 * or a photo, which the clean-up deletes. The same rule as 0168's `moderation_items_review_clean` and
 * `admin_overview()`; an item with a held word, a photo or opened on sight is real work and shows, a decided one is a
 * record and always shows.
 */
export const moderationItemShown: SQL = sql`(i.status = 'decided' OR i.subject_user_id IS NULL
    OR i.subject_user_id NOT IN (${sql.join(
      REVIEW_USER_IDS.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    OR i.source NOT IN ('report', 'new_seller') OR i.matched_terms <> '{}'
    OR EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.listing_id = i.target_id))`;
