import "server-only";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";

/**
 * TEMPORARY (T-34, removed after P6-01). How the move recognises what the seeds wrote (fu-B-p601tool; plan §1, §6).
 * The ids and patterns are written out here, so the CLI doesn't bundle the seeds; `seeded.test.ts` compares them with
 * the seeds themselves.
 */

/** Every fixed id of the demo seed (`DEMO_SHOPS`, `demoPersonIds`) starts with this. */
const DEMO_ID_PREFIX = "0199d3e0-0000-7000-8000-";
export const LOAD_ID_LIKE = "10ad5eed-%";
export const LOAD_EMAIL_LIKE = "%@load.invalid";

/** The demo seed's shops, and Google Play's review shop (W7): each server makes its own. */
export const isSeededShop = (shop: { readonly id: string }): boolean =>
  shop.id.startsWith(DEMO_ID_PREFIX) || shop.id === REVIEW_SHOP_ID;

/** `ZZ` codes are the load seed's; a real shop that drew one by chance is refused too, for a human to look at. */
export const isLoadShop = (shop: {
  readonly id: string;
  readonly slug: string;
  readonly shopCode: string;
}): boolean =>
  shop.id.startsWith(LOAD_ID_LIKE.slice(0, -1)) ||
  shop.slug.startsWith("load-shop-") ||
  shop.shopCode.startsWith("ZZ");
