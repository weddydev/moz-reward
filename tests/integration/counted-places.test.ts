import { afterEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { env } from "@/server/env";
import { takeCountedPlace } from "@/server/security/counted-places";
import { limiterRedis } from "@/server/security/rate-limit";

const keys: string[] = [];
const allowance = () => {
  const key = `${env().REDIS_KEY_PREFIX}test-places:${newId()}`;
  keys.push(key);
  return { key, max: 2, ttlSec: 60, message: "Full.", retryAfterSec: 60, name: "test-places" };
};

afterEach(async () => {
  for (const key of keys.splice(0)) await limiterRedis().del(key);
});

describe("[P5-14] an allowance's expiry", () => {
  it("[P5-14] starts again with every place taken, so a place in use is never forgotten early", async () => {
    const a = allowance();
    await takeCountedPlace(a);
    await limiterRedis().expire(a.key, 5);
    await takeCountedPlace(a);
    expect(await limiterRedis().ttl(a.key)).toBeGreaterThan(50);
    expect(await limiterRedis().get(a.key)).toBe("2");
  });

  it("[P5-14] isn't moved by a refusal, so asking again can't keep a lost place alive", async () => {
    const a = allowance();
    await takeCountedPlace(a);
    await takeCountedPlace(a);
    await limiterRedis().expire(a.key, 5);
    await expect(takeCountedPlace(a)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await limiterRedis().ttl(a.key)).toBeLessThanOrEqual(5);
    expect(await limiterRedis().get(a.key)).toBe("2");
  });
});
