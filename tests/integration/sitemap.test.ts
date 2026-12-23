import { Redis } from "ioredis";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cacheKey, cacheRedis } from "@/server/cache";
import { listedShopCodes } from "@/server/repos/sitemap";
import {
  loadSitemapShopCodes,
  SITEMAP_CACHE_KEY,
  SITEMAP_COPY_MS,
} from "@/server/services/sitemap";
import { makeShop } from "@/server/testing/factories";

const down = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
  retryStrategy: () => null,
});
afterAll(() => {
  down.disconnect();
});

describe("[P5-08] sitemap shops", () => {
  it("[P5-08] lists shops whose landing page shows; never pending, suspended or closed", async () => {
    const listed = await Promise.all(
      (["active", "expiring", "grace", "restricted"] as const).map((status) =>
        makeShop({ status }),
      ),
    );
    const hidden = await Promise.all(
      (["pending", "suspended", "closed"] as const).map((status) => makeShop({ status })),
    );
    const codes = await listedShopCodes();
    for (const s of listed) expect(codes, s.status).toContain(s.shopCode);
    for (const s of hidden) expect(codes, s.status).not.toContain(s.shopCode);
    expect([...codes].sort()).toEqual(codes);
  });

  it("[P5-08] stops at the limit it is given", async () => {
    await makeShop({ status: "active" });
    await makeShop({ status: "active" });
    expect(await listedShopCodes(1)).toHaveLength(1);
  });

  it("[P5-08] caches the list in redis-cache; with the cache down it reads through, at most once a minute", async () => {
    await cacheRedis().del(cacheKey(SITEMAP_CACHE_KEY));
    const shop = await makeShop({ status: "active" });
    const first = await loadSitemapShopCodes();
    expect(first).toContain(shop.shopCode);
    expect(JSON.parse((await cacheRedis().get(cacheKey(SITEMAP_CACHE_KEY))) ?? "[]")).toEqual(
      first,
    );
    const late = await makeShop({ status: "active" });
    expect(await loadSitemapShopCodes()).not.toContain(late.shopCode);
    // The cache is down: this process's own copy first, then the database once that is a minute old.
    expect(await loadSitemapShopCodes({ redis: down })).toEqual(first);
    const later = Date.now() + SITEMAP_COPY_MS;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    expect(await loadSitemapShopCodes({ redis: down })).toContain(late.shopCode);
    await cacheRedis().del(cacheKey(SITEMAP_CACHE_KEY));
  });
});
