import "server-only";
import { cached, cacheRedis } from "@/server/cache";
import { listedShopCodes } from "@/server/repos/sitemap";
import type { Redis } from "ioredis";

/** redis-cache key of the sitemap's shop list. */
export const SITEMAP_CACHE_KEY = "sitemap:shops";

/** A new shop reaches the sitemap within an hour; crawlers read it far less often than that. */
export const SITEMAP_TTL_SEC = 3_600;

/** How long this process answers from its own copy of the list before it reads the database again. */
export const SITEMAP_COPY_MS = 60_000;

let copy: { codes: string[]; at: number } | null = null;
let reading: Promise<string[]> | null = null;

/**
 * The list from the database, read at most once a {@link SITEMAP_COPY_MS} by this process, by one request at a time:
 * with redis-cache down (and the request limit with it, which fails open) every request comes here.
 */
function readShopCodes(): Promise<string[]> {
  if (copy && Date.now() - copy.at < SITEMAP_COPY_MS) return Promise.resolve(copy.codes);
  reading ??= listedShopCodes()
    .then((codes) => {
      copy = { codes, at: Date.now() };
      return codes;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

/**
 * The sitemap's shop codes (P5-08), kept in redis-cache for {@link SITEMAP_TTL_SEC}, so a burst of requests to
 * the public `sitemap.xml` costs one read an hour; with the cache down, one a minute (P5-14). Public data only.
 */
export function loadSitemapShopCodes(deps: { redis?: Redis } = {}): Promise<string[]> {
  return cached(SITEMAP_CACHE_KEY, SITEMAP_TTL_SEC, readShopCodes, deps.redis ?? cacheRedis());
}
