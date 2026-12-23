import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listed: vi.fn<() => Promise<string[]>>() }));
vi.mock("@/server/repos/sitemap", () => ({ listedShopCodes: mocks.listed }));
// redis-cache down: `cached` fails open, so every request runs the loader.
vi.mock("@/server/cache", () => ({
  cacheRedis: () => ({}),
  cached: (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
}));

let load: () => Promise<string[]>;
let copyMs: number;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  mocks.listed.mockReset();
  ({ loadSitemapShopCodes: load, SITEMAP_COPY_MS: copyMs } = await import("./sitemap"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[P5-14] sitemap shops with the cache down", () => {
  it("[P5-14] a burst of requests is one database read, and the next only a minute later", async () => {
    mocks.listed.mockResolvedValue(["aaaa"]);
    expect(await Promise.all([load(), load(), load()])).toEqual([["aaaa"], ["aaaa"], ["aaaa"]]);
    vi.advanceTimersByTime(copyMs - 1);
    await load();
    expect(mocks.listed).toHaveBeenCalledTimes(1);

    mocks.listed.mockResolvedValue(["aaaa", "bbbb"]);
    vi.advanceTimersByTime(1);
    expect(await load()).toEqual(["aaaa", "bbbb"]);
    expect(mocks.listed).toHaveBeenCalledTimes(2);
  });

  it("[P5-14] a failed read is not kept: the next request reads again", async () => {
    mocks.listed.mockRejectedValueOnce(new Error("database down"));
    await expect(load()).rejects.toThrow("database down");
    mocks.listed.mockResolvedValue(["aaaa"]);
    expect(await load()).toEqual(["aaaa"]);
  });
});
