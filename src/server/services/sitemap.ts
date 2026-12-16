import "server-only";
import { cached, cacheRedis } from "@/server/cache";
import { listedShopCodes } from "@/server/repos/sitemap";
import type { Redis } from "ioredis";

/** redis-cache key of the sitemap's shop list. */
export const SITEMAP_CACHE_KEY = "sitemap:shops";

/** A new shop reaches the sitemap within an hour; crawlers read it far less often than that. */
export const SITEMAP_TTL_SEC = 3_600;

/**
 * The sitemap's shop codes (P5-08), kept in redis-cache for {@link SITEMAP_TTL_SEC}, so a burst of requests to
 * the public `sitemap.xml` costs one read an hour. Public data only; reads through when the cache is down.
 */
export function loadSitemapShopCodes(deps: { redis?: Redis } = {}): Promise<string[]> {
  return cached(
    SITEMAP_CACHE_KEY,
    SITEMAP_TTL_SEC,
    () => listedShopCodes(),
    deps.redis ?? cacheRedis(),
  );
}
