import "server-only";
import type { ShopCode } from "@/lib/brand";
import { normaliseShopCode } from "@/lib/codes";
import { londonDate } from "@/lib/time";
import { REVIEW_SHOP_CODE } from "@/server/auth/review-account";
import type { CustomerScope } from "@/server/authz/scope";
import { cached, cacheKey, cacheRedis } from "@/server/cache";
import { log } from "@/server/log";
import { isReviewer } from "@/server/repos/review-wall";
import { readShopLanding, type ShopLandingData } from "@/server/repos/shops";
import { bumpOffersFeed } from "./offers-feed-cache";
import type { Redis } from "ioredis";

/**
 * Shop landing data (P1-02, ARCHITECTURE §5 "CSP and caching"): the public profile behind `/s/[code]` is kept
 * in redis-cache for 60 s, keyed by shop code, so a burst of scans costs one database read. HTML is never
 * cached. The cached value is public data only (`ShopLandingData` has no user fields); per-user state is read
 * per request by the page and never written here. Fails open: redis-cache down → read from the database.
 */
export const LANDING_TTL_SEC = 60;

/** Bump when `ShopLandingData` changes shape, so a release never reads the previous release's entries. */
const KEY_VERSION = "v2"; // v2 (P1-08): `reward` preview added
export const landingCacheKey = (shopCode: string): string =>
  `shop-landing:${KEY_VERSION}:${shopCode}`;

/** In-flight loads per code in this process: a cold-cache burst for one code makes one database read. */
const inflight = new Map<string, Promise<ShopLandingData>>();

export type LandingDeps = {
  redis?: Redis;
  /** Injectable for tests (query counter). */
  read?: (shopCode: ShopCode, today: string, now: Date) => Promise<ShopLandingData>;
  /** Injectable clock: today's London date frames the closures window. */
  now?: () => Date;
};

/**
 * The landing data for a scanned or typed code. Anything that can't be a shop code is `none` without touching
 * the cache or the database. Unknown codes are cached as `none` too (a burst of one bad code stays cheap).
 */
export async function loadShopLanding(
  input: string,
  deps: LandingDeps = {},
): Promise<ShopLandingData> {
  const shopCode = normaliseShopCode(input);
  if (!shopCode) return { kind: "none" };
  const running = inflight.get(shopCode);
  if (running) return running;
  const read = deps.read ?? readShopLanding;
  const load = cached(
    landingCacheKey(shopCode),
    LANDING_TTL_SEC,
    () => {
      const now = deps.now?.() ?? new Date();
      return read(shopCode, londonDate(now), now);
    },
    deps.redis ?? cacheRedis(),
  ).finally(() => inflight.delete(shopCode));
  inflight.set(shopCode, load);
  return load;
}

/**
 * The landing data for one viewer (W7 part 4b): everybody gets the shared entry above, except Google Play's review
 * account, which reads the database under its own scope (its own shop opens, any other code is `none`) and never
 * writes the cache. A page that hasn't loaded its viewer yet passes the loader: it is asked only for a code that names
 * a shop, so an unknown code costs a visitor nothing more.
 */
export async function loadShopLandingFor(
  viewer: CustomerScope | null | (() => Promise<CustomerScope | null>),
  input: string,
): Promise<ShopLandingData> {
  const shopCode = normaliseShopCode(input);
  if (!shopCode) return { kind: "none" };
  if (typeof viewer !== "function")
    return viewer && isReviewer(viewer)
      ? readReviewerLanding(viewer, shopCode)
      : loadShopLanding(shopCode);
  const shared = await loadShopLanding(shopCode);
  if (shared.kind === "none" && shopCode !== REVIEW_SHOP_CODE) return shared;
  const scope = await viewer();
  return scope && isReviewer(scope) ? readReviewerLanding(scope, shopCode) : shared;
}

function readReviewerLanding(scope: CustomerScope, shopCode: ShopCode): Promise<ShopLandingData> {
  const now = new Date();
  return readShopLanding(shopCode, londonDate(now), now, scope);
}

/**
 * Drops a shop's cached landing data at once. **Every writer of `shops`, `shop_hours` or `shop_closures`
 * calls this after its commit** (profile, hours, closures, status/plan changes); a guard test fails on a
 * writer that doesn't (tests/integration/shop-landing.test.ts). If redis-cache is down the entry can't be
 * dropped, but then nothing new is being cached either and the TTL bounds staleness to 60 s.
 */
export async function invalidateShopLanding(
  shopCode: string,
  redis: Redis = cacheRedis(),
): Promise<void> {
  await bumpOffersFeed(redis); // the shop's status, name and logo show in the offers feed too (P3-05)
  try {
    await redis.del(cacheKey(landingCacheKey(shopCode)));
  } catch (err) {
    log().warn(
      { err, shopCode },
      "shop landing cache: invalidation failed (TTL bounds it to 60 s)",
    );
  }
}
