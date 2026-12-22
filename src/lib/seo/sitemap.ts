import type { LegalPage } from "@/content/legal/types";
import { legalHref } from "@/lib/legal-paths";
import type { SeoAppEnv } from "./robots";

/** The sitemap protocol's limit per file (sitemaps.org): past it a sitemap index would be needed. */
export const SITEMAP_MAX_URLS = 50_000;

/**
 * Shops whose landing page shows (`readShopLanding`: pending is unknown to visitors; suspended and closed show only
 * their name and are not listed).
 */
export const SITEMAP_SHOP_STATUSES = ["active", "expiring", "grace", "restricted"] as const;

/** Public pages that are always there, in sitemap order. */
const STATIC_PATHS = ["/", "/join", "/offers", "/help", "/install", "/install/shops"] as const;

export type SitemapEntry = { url: string };

/**
 * sitemap.xml for one deployment (P5-08; DECISIONS "P5-08 step B"). Production: the public pages, the policy pages
 * signed off by the solicitor (drafts are `noindex`, H-74) at their canonical address, and each listed shop's
 * landing page, capped at {@link SITEMAP_MAX_URLS}. Offers, listings and sellers are left out (short-lived, and
 * `noindex` on the page). Elsewhere it is empty: robots.txt disallows everything there.
 */
export function sitemapEntries(
  appEnv: SeoAppEnv,
  appUrl: string,
  input: { shopCodes: readonly string[]; legalPages: readonly LegalPage[] },
): SitemapEntry[] {
  if (appEnv !== "production") return [];
  const origin = new URL(appUrl).origin;
  const paths = [
    ...STATIC_PATHS,
    ...input.legalPages.filter((p) => !p.draft).map((p) => legalHref(p.slug)),
    ...input.shopCodes.map((code) => `/s/${encodeURIComponent(code)}`),
  ];
  return [...new Set(paths)]
    .slice(0, SITEMAP_MAX_URLS)
    .map((path) => ({ url: `${origin}${path}` }));
}
