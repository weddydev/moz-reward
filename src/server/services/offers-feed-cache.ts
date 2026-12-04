import "server-only";
import { createHash } from "node:crypto";
import { newId } from "@/lib/id";
import { cached, cacheKey, cacheRedis } from "@/server/cache";
import { log } from "@/server/log";
import type { Redis } from "ioredis";

/**
 * The offers feed's cached anonymous data (P3-05, plan §3): 60 s in redis-cache, visitors only, never a location and
 * never anything about a user. Every key carries a generation; a change to an offer or a shop replaces it, so all
 * earlier entries are unreachable at once (a load that started before the change writes under the old one).
 */
export const FEED_TTL_SEC = 60;
/** Bump when the cached shape changes, so a release never reads the previous release's entries. */
const KEY_VERSION = "v1";
const GENERATION = "offers-feed:generation";

/** Call after the commit. Redis down: nothing new is cached either, and the TTL bounds staleness to 60 s. */
export async function bumpOffersFeed(redis: Redis = cacheRedis()): Promise<void> {
  try {
    await redis.set(cacheKey(GENERATION), newId());
  } catch (err) {
    log().warn({ err }, "offers feed cache: invalidation failed (TTL bounds it to 60 s)");
  }
}

/** `parts` name the query; hashed, so a search text never appears in a key. */
export async function cachedFeed<T>(
  parts: Record<string, string | null>,
  load: () => Promise<T>,
  redis: Redis = cacheRedis(),
): Promise<T> {
  let generation: string;
  try {
    generation = (await redis.get(cacheKey(GENERATION))) ?? "0";
  } catch (err) {
    log().warn({ err }, "offers feed cache unavailable: reading through (fail open)");
    return load();
  }
  const query = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  return cached(`offers-feed:${KEY_VERSION}:${generation}:${query}`, FEED_TTL_SEC, load, redis);
}
