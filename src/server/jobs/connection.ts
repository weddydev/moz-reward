import "server-only";
import { Redis } from "ioredis";
import { env } from "@/server/env";

/**
 * Redis connections (P0-04, split in P0-18). Two instances, never mixed (ARCHITECTURE §6, §9):
 * - **redis-queue** (`REDIS_URL`, `noeviction`): BullMQ (producer/worker) and the rate limiter. Nothing here
 *   may ever be evicted.
 * - **redis-cache** (`REDIS_CACHE_URL`, `allkeys-lru`): the data cache and pub/sub. Filling it evicts only
 *   cache entries.
 * Workers block on Redis and retry forever (`maxRetriesPerRequest: null`, a BullMQ requirement). Producers
 * fail fast with a command deadline, so a request never hangs when Redis is down. Keys are namespaced by
 * REDIS_KEY_PREFIX (per test worker).
 */
export type ConnectionRole =
  "producer" | "worker" | "limiter" | "ratelimit" | "cache" | "subscriber";

/** Local/test default for the cache instance (infra/docker-compose.dev.yml); required elsewhere (env.ts). */
const LOCAL_CACHE_URL = "redis://:moz@localhost:6380";
export const cacheUrl = (): string => env().REDIS_CACHE_URL ?? LOCAL_CACHE_URL;

export function createRedis(role: ConnectionRole): Redis {
  if (role === "subscriber") {
    // P1-10: the web process's one shared pub/sub subscriber on redis-cache (ARCHITECTURE §7). It never gives
    // up: SUBSCRIBEs queue while Redis is down and ioredis re-subscribes every channel on reconnect. Streams
    // learn of the outage from the connection events (the hub sends `degraded`), not from a failed command.
    return new Redis(cacheUrl(), {
      connectionName: "moz:subscriber",
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
      autoResubscribe: true,
      connectTimeout: 2_000,
    });
  }
  if (role === "limiter" || role === "ratelimit" || role === "cache") {
    // On the request path: commands queue briefly while the connection comes up (the first request after
    // start-up must not be refused), but every command has a hard deadline so a request never hangs.
    // `ratelimit` is the sliding-window limiter's own connection: its 750 ms verdict deadline is its own
    // (LIMIT_DEADLINE_MS, rate-limit.ts: a reply that arrived during a stalled event loop wins, C-302), so the
    // 10 s here only bounds queued commands when Redis hangs; a stall longer than 10 s still loses to it
    // (DECISIONS 6 Dec "limiter deadline"). `limiter` (guards, grants, markers) keeps its 750 ms command timeout.
    return new Redis(role === "cache" ? cacheUrl() : env().REDIS_URL, {
      connectionName: `moz:${role}`,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      commandTimeout: role === "cache" ? 250 : role === "ratelimit" ? 10_000 : 750,
      connectTimeout: 2_000,
    });
  }
  return new Redis(env().REDIS_URL, {
    connectionName: `moz:${role}`,
    maxRetriesPerRequest: role === "worker" ? null : 1,
    enableOfflineQueue: role === "worker",
    connectTimeout: 5_000,
    // CR-M3 (C-11): an enqueue never waits more than 2 s on Redis (the outbox relay retries it later).
    ...(role === "producer" ? { commandTimeout: 2_000 } : {}),
  });
}

export const bullPrefix = (): string => `${env().REDIS_KEY_PREFIX}bull`;
