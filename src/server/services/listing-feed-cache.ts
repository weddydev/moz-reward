import "server-only";
import { createHash } from "node:crypto";
import { newId } from "@/lib/id";
import { cached, cacheKey, cacheRedis } from "@/server/cache";
import { log } from "@/server/log";
import type { Redis } from "ioredis";

/**
 * The marketplace's cached anonymous pages (P4-01 step E, plan §4, §9): 60 s in redis-cache, for visitors only
 * (a signed-in customer's blocks make their pages personal, so they always read the database). A key holds the
 * category, cursor and a hash of the search text only: never a location (near me is never cached) and nothing about
 * a user. Every key carries a generation; any listing change replaces it after its commit, so earlier entries are
 * unreachable at once. Pages are checked again for expiry at read time (`isLive`).
 */
export const MARKET_FEED_TTL_SEC = 60;
/** Bump when the cached shape changes, so a release never reads the previous release's entries. */
const KEY_VERSION = "v1";
const GENERATION = "market-feed:generation";

/** Call after the commit. Redis down: nothing new is cached either, and the TTL bounds staleness to 60 s. */
export async function bumpMarketFeed(redis: Redis = cacheRedis()): Promise<void> {
  try {
    await redis.set(cacheKey(GENERATION), newId());
  } catch (err) {
    log().warn({ err }, "market feed cache: invalidation failed (TTL bounds it to 60 s)");
  }
}

/** `parts` name the query; hashed, so a search text never appears in a key. Redis down → reads through. */
export async function cachedMarketPage<T>(
  parts: Record<string, string | null>,
  load: () => Promise<T>,
  redis: Redis = cacheRedis(),
): Promise<T> {
  let generation: string;
  try {
    generation = (await redis.get(cacheKey(GENERATION))) ?? "0";
  } catch (err) {
    log().warn({ err }, "market feed cache unavailable: reading through (fail open)");
    return load();
  }
  const query = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  return cached(
    `market-feed:${KEY_VERSION}:${generation}:${query}`,
    MARKET_FEED_TTL_SEC,
    load,
    redis,
  );
}
