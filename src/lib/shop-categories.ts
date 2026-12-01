/** Client-safe and dependency-free (the public landing page imports it; P2-05). */

/**
 * Shop categories the owner picks from (stored key → label). The landing page's label for an unknown key tidies
 * the key instead (src/features/landing/view.ts), so older or admin-set keys still read well.
 */
export const SHOP_CATEGORIES = {
  cafe: "Café",
  "coffee-shop": "Coffee shop",
  restaurant: "Restaurant",
  takeaway: "Takeaway",
  bakery: "Bakery",
  pub: "Pub",
  bar: "Bar",
  barber: "Barber",
  salon: "Salon",
  "beauty-salon": "Beauty salon",
  beauty: "Beauty",
  grocer: "Grocer",
  convenience: "Convenience store",
  retail: "Shop",
  other: "Other",
} as const satisfies Record<string, string>;
export type ShopCategory = keyof typeof SHOP_CATEGORIES;

export const isShopCategory = (key: string): key is ShopCategory =>
  Object.prototype.hasOwnProperty.call(SHOP_CATEGORIES, key);
