import "server-only";
import {
  CONTENT_SETTING_DEFAULTS,
  type ContentSettingKey,
  type ContentSettingValue,
  contentSettingValue,
} from "@/lib/content-settings";
import { publicScope } from "@/server/authz/scope";
import { cached, cacheKey, cacheRedis } from "@/server/cache";
import { log } from "@/server/log";
import { findContentSetting } from "@/server/repos/content-settings";

/**
 * Content settings read API (P4-01 plan §2; P4-09 adds the admin editor, which calls `bumpContentSetting` after a
 * save). The stored value is cached on redis-cache for 60 s (`cs:<key>`, fails open: cache down → the DB) and is
 * validated against the key's schema after every read, cached or not, so a bad edit or a poisoned cache entry falls
 * back to the seeded default. Never throws to the page: a failed DB read logs and serves the default.
 */

const READ = publicScope("content settings are global configuration, readable by every request");
export const CONTENT_SETTING_TTL_S = 60;
const cacheName = (key: ContentSettingKey) => `cs:${key}`;

export async function readSetting<K extends ContentSettingKey>(
  key: K,
): Promise<ContentSettingValue<K>> {
  let stored: unknown;
  try {
    // `null` stands for "no row" in the cache (JSON has no undefined).
    stored = await cached(
      cacheName(key),
      CONTENT_SETTING_TTL_S,
      async () => (await findContentSetting(READ, key)) ?? null,
    );
  } catch (err) {
    log().error({ err, key }, "content setting unreadable: serving the default");
    return structuredClone(CONTENT_SETTING_DEFAULTS[key]);
  }
  return contentSettingValue(key, stored);
}

/** Drops a key's cached value, so the next read sees the saved one (P4-09's editor). Fails open: the TTL ends it. */
export async function bumpContentSetting(key: ContentSettingKey): Promise<void> {
  try {
    await cacheRedis().del(cacheKey(cacheName(key)));
  } catch (err) {
    log().warn({ err, key }, "content setting cache bump failed (expires within 60 s)");
  }
}

/** Is `slug` one of the categories in force now (create and edit check it server-side, plan §2)? */
export async function isMarketplaceCategory(slug: string): Promise<boolean> {
  return (await readSetting("marketplace_categories")).some((c) => c.slug === slug);
}
