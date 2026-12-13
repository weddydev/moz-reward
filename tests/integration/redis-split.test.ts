import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it, vi } from "vitest";
import { redisFacts, redisPairProblem } from "@/server/boot";
import { cached, cacheKey, cacheRedis, closeCache } from "@/server/cache";
import { createRedis } from "@/server/jobs/connection";
import { limiterRedis } from "@/server/security/rate-limit";

const down = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
  retryStrategy: () => null,
});
const producer = createRedis("producer");

afterAll(async () => {
  down.disconnect();
  await producer.quit();
  await closeCache();
});

const policy = async (r: Redis): Promise<string | undefined> =>
  (await r.config("GET", "maxmemory-policy"))[1];
const runId = async (r: Redis): Promise<string | undefined> =>
  /run_id:(\w+)/.exec(await r.info("server"))?.[1];

// The fill-to-maxmemory check runs alone: redis-cache-fill.exclusive.test.ts (KI-360).
describe("[P0-18] Redis split: queue and limiter never share an instance with the cache (AC3)", () => {
  it("the boot check reads both servers and accepts the real pair; one server twice is refused", async () => {
    const queue = await redisFacts(limiterRedis());
    const cache = await redisFacts(cacheRedis());
    expect(queue.policy).toBe("noeviction");
    expect(redisPairProblem(queue, cache)).toBeNull();
    // A second connection to the queue server posing as the cache (e.g. another db number).
    const sameServer = createRedis("worker");
    try {
      expect(redisPairProblem(queue, await redisFacts(sameServer))).toMatch(/same Redis server/);
    } finally {
      sameServer.disconnect();
    }
  });

  it("queue + limiter run on a noeviction instance; the cache on a separate allkeys-lru one", async () => {
    expect(await policy(limiterRedis())).toBe("noeviction");
    expect(await policy(producer)).toBe("noeviction");
    expect(await policy(cacheRedis())).toBe("allkeys-lru");
    expect(await runId(cacheRedis())).not.toBe(await runId(limiterRedis()));
  });
});

describe("[P0-18] cached(): public reads fail open (SECURITY §6, ARCHITECTURE §5)", () => {
  it("serves from the cache within the TTL", async () => {
    const key = `probe:${randomUUID()}`;
    const loader = vi.fn(() => Promise.resolve({ name: "Brew" }));
    expect(await cached(key, 60, loader)).toEqual({ name: "Brew" });
    await vi.waitFor(async () => {
      expect(await cacheRedis().exists(cacheKey(key))).toBe(1);
    });
    expect(await cached(key, 60, loader)).toEqual({ name: "Brew" });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("Redis down: the loader answers, nothing throws", async () => {
    const loader = vi.fn(() => Promise.resolve(42));
    expect(await cached(`probe:${randomUUID()}`, 60, loader, down)).toBe(42);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
