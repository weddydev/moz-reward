import "server-only";
import { and, asc, inArray } from "drizzle-orm";
import { SITEMAP_MAX_URLS, SITEMAP_SHOP_STATUSES } from "@/lib/seo/sitemap";
import { publicScope } from "@/server/authz/scope";
import { shops } from "@/server/db/schema";
import { withScope } from "./_base";
import { shopOnViewersSide } from "./review-wall";

const SITEMAP_READ = publicScope(
  "sitemap.xml: the codes of shops whose public landing page shows (printed on their QR codes)",
);

/**
 * The codes of the shops whose landing page shows (P5-08), in code order, at most `limit`. Codes only: the
 * landing page itself is public; RLS (`shops_public`) hides pending shops as the second wall.
 */
export async function listedShopCodes(limit: number = SITEMAP_MAX_URLS): Promise<string[]> {
  return withScope(SITEMAP_READ, async (q) => {
    const rows = await q
      .select({ code: shops.shopCode })
      .from(shops)
      .where(
        and(
          inArray(shops.status, [...SITEMAP_SHOP_STATUSES]),
          shopOnViewersSide(shops.id, SITEMAP_READ),
        ),
      )
      .orderBy(asc(shops.shopCode))
      .limit(limit);
    return rows.map((r) => r.code);
  });
}
