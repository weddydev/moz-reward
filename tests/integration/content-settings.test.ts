import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import {
  bumpContentSetting,
  isMarketplaceCategory,
  readSetting,
} from "@/server/services/content-settings";

/**
 * [P4-01] step B (plan §2): the content settings read API. The stored value wins when it passes the key's schema;
 * missing, invalid or a poisoned cache entry → the seeded default. Cached 60 s; `bumpContentSetting` drops it.
 */

const KEY = "marketplace_categories" as const;
const CACHE = cacheKey(`cs:${KEY}`);

async function store(value: unknown): Promise<void> {
  await db()
    .insert(contentSettings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({ target: contentSettings.key, set: { value } });
  await bumpContentSetting(KEY);
}

afterEach(async () => {
  await db().delete(contentSettings).where(eq(contentSettings.key, KEY));
  await cacheRedis().del(CACHE);
});

describe("[P4-01] content settings read API", () => {
  it("serves the stored value when it passes the schema, else the default; missing → the default", async () => {
    await bumpContentSetting(KEY);
    expect(await readSetting(KEY)).toEqual([...MARKETPLACE_CATEGORIES_DEFAULT]);
    const custom = [{ slug: "bikes", label: "Bikes" }];
    await store(custom);
    expect(await readSetting(KEY)).toEqual(custom);
    await store([{ slug: "Bad Slug", label: "x" }]);
    expect(await readSetting(KEY)).toEqual([...MARKETPLACE_CATEGORIES_DEFAULT]);
  });

  it("caches the stored value until a bump", async () => {
    await store([{ slug: "bikes", label: "Bikes" }]);
    expect(await readSetting(KEY)).toEqual([{ slug: "bikes", label: "Bikes" }]);
    await db()
      .update(contentSettings)
      .set({ value: [{ slug: "prams", label: "Prams" }] })
      .where(eq(contentSettings.key, KEY));
    expect(await readSetting(KEY)).toEqual([{ slug: "bikes", label: "Bikes" }]);
    expect(await cacheRedis().ttl(CACHE)).toBeGreaterThan(50);
    await bumpContentSetting(KEY);
    expect(await readSetting(KEY)).toEqual([{ slug: "prams", label: "Prams" }]);
  });

  it("re-validates after a cache read: a poisoned entry serves the default", async () => {
    await cacheRedis().set(CACHE, JSON.stringify([{ slug: "<script>", label: "x" }]), "EX", 60);
    expect(await readSetting(KEY)).toEqual([...MARKETPLACE_CATEGORIES_DEFAULT]);
  });

  it("checks a category slug against the list in force", async () => {
    await bumpContentSetting(KEY);
    expect(await isMarketplaceCategory("electronics")).toBe(true);
    expect(await isMarketplaceCategory("bikes")).toBe(false);
    await store([{ slug: "bikes", label: "Bikes" }]);
    expect(await isMarketplaceCategory("bikes")).toBe(true);
    expect(await isMarketplaceCategory("electronics")).toBe(false);
  });
});
