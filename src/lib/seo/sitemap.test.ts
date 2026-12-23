import { describe, expect, it } from "vitest";
import { LEGAL_PAGES } from "@/content/legal";
import type { LegalPage } from "@/content/legal/types";
import { legalHref } from "@/lib/legal-paths";
import { robotsRules } from "./robots";
import { SITEMAP_MAX_URLS, SITEMAP_SHOP_STATUSES, sitemapEntries } from "./sitemap";

const ORIGIN = "https://app.mozrewards.com";

const legal = (slug: string, draft: boolean): LegalPage =>
  ({ ...Object.values(LEGAL_PAGES).find(Boolean), slug, draft }) as LegalPage;

const urls = (entries: { url: string }[]): string[] => entries.map((e) => e.url);

describe("[P5-08] sitemap.xml in production", () => {
  it("[P5-08] lists the public pages, the signed-off policy pages at their canonical address and the listed shops", () => {
    const entries = sitemapEntries("production", `${ORIGIN}/`, {
      shopCodes: ["BREW42", "CAFE7"],
      legalPages: [legal("privacy-policy", false), legal("game-rules", false)],
    });
    expect(urls(entries)).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/join`,
      `${ORIGIN}/offers`,
      `${ORIGIN}/help`,
      `${ORIGIN}/install`,
      `${ORIGIN}/install/shops`,
      `${ORIGIN}${legalHref("privacy-policy")}`,
      `${ORIGIN}${legalHref("game-rules")}`,
      `${ORIGIN}/s/BREW42`,
      `${ORIGIN}/s/CAFE7`,
    ]);
  });

  it("[P5-08] leaves out draft policy pages (they are noindex until the solicitor signs them off)", () => {
    const entries = sitemapEntries("production", ORIGIN, {
      shopCodes: [],
      legalPages: [legal("privacy-policy", true), legal("terms-of-use", false)],
    });
    expect(urls(entries)).not.toContain(`${ORIGIN}${legalHref("privacy-policy")}`);
    expect(urls(entries)).toContain(`${ORIGIN}${legalHref("terms-of-use")}`);
  });

  it("[P5-08] every URL is allowed by production robots.txt (no private page is ever listed)", () => {
    const rules = robotsRules("production", ORIGIN);
    const disallow = [rules.rules.disallow ?? []].flat();
    const allow = [rules.rules.allow ?? []].flat();
    const entries = sitemapEntries("production", ORIGIN, {
      shopCodes: ["BREW42"],
      legalPages: Object.values(LEGAL_PAGES).flatMap((p) => (p ? [{ ...p, draft: false }] : [])),
    });
    for (const { url } of entries) {
      const path = new URL(url).pathname;
      const d = Math.max(-1, ...disallow.filter((p) => path.startsWith(p)).map((p) => p.length));
      const a = Math.max(-1, ...allow.filter((p) => path.startsWith(p)).map((p) => p.length));
      expect(a >= d, path).toBe(true);
    }
  });

  it("[P5-08] encodes shop codes and drops duplicates", () => {
    const entries = sitemapEntries("production", ORIGIN, {
      shopCodes: ["A B", "A B"],
      legalPages: [],
    });
    expect(urls(entries).filter((u) => u.includes("/s/"))).toEqual([`${ORIGIN}/s/A%20B`]);
  });

  it("[P5-08] never exceeds the sitemap protocol's 50,000 URLs", () => {
    const shopCodes = Array.from({ length: SITEMAP_MAX_URLS + 10 }, (_, i) => `S${String(i)}`);
    const entries = sitemapEntries("production", ORIGIN, { shopCodes, legalPages: [] });
    expect(entries).toHaveLength(SITEMAP_MAX_URLS);
    expect(urls(entries)[0]).toBe(`${ORIGIN}/`);
  });

  it("[P5-08] lists the shop statuses whose landing page shows, never pending, suspended or closed", () => {
    expect([...SITEMAP_SHOP_STATUSES].sort()).toEqual(
      ["active", "expiring", "grace", "restricted"].sort(),
    );
  });
});

describe("[P5-08] sitemap.xml outside production", () => {
  for (const appEnv of ["staging", "local", "test"] as const) {
    it(`[P5-08] ${appEnv}: empty (robots.txt disallows everything there)`, () => {
      expect(
        sitemapEntries(appEnv, "https://staging.mozrewards.com", {
          shopCodes: ["BREW42"],
          legalPages: [legal("privacy-policy", false)],
        }),
      ).toEqual([]);
    });
  }
});
