/** Apart from `card-cache.ts`, so sign-out's small fallback (in every shop page's initial JS) can name them. */
export const CARD_CACHE = "moz-card-token";
export const WALLET_CACHE = "moz-wallet-snapshot";
/**
 * Every cache that belongs to a person (public/sw.js PERSONAL_CACHES). The page deletes them itself too: the worker in
 * charge may be an older version that doesn't know them all.
 */
export const PERSONAL_CACHES = [CARD_CACHE, WALLET_CACHE, "moz-images-v1"] as const;
