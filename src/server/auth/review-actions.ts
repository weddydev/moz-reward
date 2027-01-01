import "server-only";
import type { Principal } from "@/server/authz/policies";
import type { Scope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { isOfferOfShop } from "@/server/repos/review-targets";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_CODE,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
} from "./review-account";

/**
 * W7 part 4a (C-327, `docs/plans/review-account.md` A4): what Google Play's review account may run. Deny by default:
 * `execute()` refuses it every action and template route that isn't named here, so one added later is closed until
 * someone opens it here. **That holds for `execute()` only:** a hand-written route must call `assertReviewMay` (and
 * `assertReviewTarget` when its input names a target) itself. What catches a route that forgets is the authz matrix
 * (`tests/authz/harness.ts`): it expects the review account to be refused on every entry not in its `REVIEW_MAY`.
 */
export const REVIEW_REFUSAL = "This is a test account, so this isn't available here.";

/** True when the input's target is the review account's own, the review shop's or the review seller's. */
type Target = (input: Record<string, unknown>, scope: Scope) => boolean | Promise<boolean>;

/** Names no target, or one the service itself looks up among the caller's own rows. */
const own: Target = () => true;
const id = (v: unknown): string => (typeof v === "string" ? v.toLowerCase() : "");
const reviewShop: Target = ({ shopId }) => id(shopId) === REVIEW_SHOP_ID;
const reviewShopOffer: Target = ({ offerId }, scope) =>
  scope.kind === "customer" && isOfferOfShop(scope, id(offerId), REVIEW_SHOP_ID);
/** The game: practice (no shop), or the review shop. */
const reviewGame: Target = ({ shopId }) => shopId === null || id(shopId) === REVIEW_SHOP_ID;
const isReviewListing = (listingId: unknown): boolean => REVIEW_LISTING_IDS.includes(id(listingId));
const reviewSeller: Target = ({ listingId, sellerCode }) =>
  listingId === undefined ? sellerCode === REVIEW_SELLER_CODE : isReviewListing(listingId);
const reviewSellerReport: Target = ({ kind, targetId, sellerCode }) =>
  (kind === "listing" && isReviewListing(targetId)) ||
  (kind === "seller" && sellerCode === REVIEW_SELLER_CODE);

export const REVIEW_ACTIONS: ReadonlyMap<string, Target> = new Map<string, Target>([
  // Wallet and card. The codes only show: no team exists to confirm one.
  ["celebration.claim", own],
  ["points.request", reviewShop],
  ["rewards.redeem-code", own],
  ["rewards.code-status", own],
  // Offers and the Daily Drop. What was claimed or saved goes when access goes off (review_content_clean).
  ["offers-feed.more", own],
  ["offers-feed.near", own],
  ["offers-feed.save", reviewShopOffer],
  ["offer-claims.claim", reviewShopOffer],
  ["offer-claims.show-code", own],
  // Rate a visit: the same for every star (COMPLIANCE §1).
  ["feedback.send", reviewShop],
  // The game writes the account's own games and best score, and no fraud flag (`jobs/handlers.ts`). The review shop has
  // no game reward, so no play reaches a ledger. "Show me on leaderboards" is a consent record, so it stays closed.
  ["game.start", reviewGame],
  ["game.submit", own],
  ["game.board", reviewShop],
  // Notifications on or off. The marketing categories are consent records, so they stay closed.
  ["notifications.read", own],
  ["notifications.read-all", own],
  ["push.subscribe", own],
  ["push.restorable", own],
  ["push.restore", own],
  ["push.unsubscribe", own],
  ["membership.mute", reviewShop],
  // The Market (A1): its own listings, and the review seller's.
  ["market.listings.more", own],
  ["market.listings.near", own],
  ["market.listing.create", own],
  ["market.listing.edit", own],
  ["market.listing.renew", own],
  ["market.listing.sold", own],
  ["market.listing.delete", own],
  ["market.listing.phone_hidden", own],
  ["market.uploads.issue", own],
  ["market.uploads.submit", own],
  ["market.uploads.state", own],
  ["market.reveal", reviewSeller],
  ["market.seller.block", reviewSeller],
  ["market.seller.unblock", reviewSeller],
  ["moderation.report", reviewSellerReport],
]);

const refused = (): AppError => new AppError("FORBIDDEN", REVIEW_REFUSAL);

/** Refuses the review account anything not on the list. Nobody else is affected: one comparison, no query. */
export function assertReviewMay(principal: Principal | null, name: string): void {
  if (principal?.userId === REVIEW_USER_ID && !REVIEW_ACTIONS.has(name)) throw refused();
}

/** Refuses it a target outside its own rows, the review shop and the review seller. */
export async function assertReviewTarget(
  principal: Principal | null,
  name: string,
  input: unknown,
  scope: Scope,
): Promise<void> {
  if (principal?.userId !== REVIEW_USER_ID) return;
  const target = REVIEW_ACTIONS.get(name);
  if (!target || !(await target((input ?? {}) as Record<string, unknown>, scope))) throw refused();
}
