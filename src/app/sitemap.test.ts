import { afterEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ shops: 0 }));
vi.mock("@/server/services/sitemap", () => ({
  loadSitemapShopCodes: () => {
    reads.shops += 1;
    return Promise.resolve(["BREW42"]);
  },
}));
vi.mock("@/server/env", () => ({
  env: () => ({ APP_ENV: "production", APP_URL: "https://app.mozrewards.com" }),
}));

import robots from "./robots";
import sitemap from "./sitemap";

describe("[P5-14] W3: production's sitemap.xml and robots.txt", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    reads.shops = 0;
  });

  it("[P5-14] W3: private: an empty sitemap without reading the shops, and robots.txt closes everything", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    expect(await sitemap()).toEqual([]);
    expect(reads.shops).toBe(0);
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  });

  it("[P5-14] W3: open: the shops are listed and robots.txt names the sitemap", async () => {
    vi.stubEnv("SITE_ACCESS", "open");
    expect((await sitemap()).map((e) => e.url)).toContain("https://app.mozrewards.com/s/BREW42");
    expect(robots().sitemap).toBe("https://app.mozrewards.com/sitemap.xml");
  });
});
