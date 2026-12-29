import { LEGAL_PAGES } from "@/content/legal";
import { sitemapEntries } from "@/lib/seo/sitemap";
import { env } from "@/server/env";
import { siteIsPrivate } from "@/server/security/site-access";
import { loadSitemapShopCodes } from "@/server/services/sitemap";
import type { MetadataRoute } from "next";

// Per request: APP_ENV is read at run time (one image, two environments), and the shop list changes.
export const dynamic = "force-dynamic";

/** `/sitemap.xml` (P5-08): the public pages and listed shops in production; empty elsewhere. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const e = env();
  // W3: while production is private the shops are not read at all (Redis holds the list).
  if (e.APP_ENV !== "production" || siteIsPrivate()) return [];
  return sitemapEntries(e.APP_ENV, e.APP_URL, {
    shopCodes: await loadSitemapShopCodes(),
    legalPages: Object.values(LEGAL_PAGES).flatMap((p) => (p ? [p] : [])),
  });
}
