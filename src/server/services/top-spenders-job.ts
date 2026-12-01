import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { FIRST_SHOP, refreshShopTopSpenders, shopIdPage } from "@/server/repos/top-spenders";

/**
 * `scheduled:top-spenders` (P2-03, daily 03:30 UK time; DECISIONS 29 Nov): every shop's "Top 10% by spend (rolling
 * 90 days)" as of the run, for the Customers page (migration 0041). One statement per shop, shops in keyset pages;
 * idempotent (a repeated run writes the same set; an older `now` never replaces a newer snapshot). All shops use
 * one `now`, so every snapshot of a run has the same time.
 */
export const TOP_SPENDERS_SHOP_PAGE = 200;

export type TopSpendersRun = { shops: number; members: number };

export async function runTopSpendersRefresh(
  scope: SystemScope,
  now: Date = new Date(),
  opts: { pageSize?: number } = {},
): Promise<TopSpendersRun> {
  const pageSize = opts.pageSize ?? TOP_SPENDERS_SHOP_PAGE;
  let after = FIRST_SHOP;
  let shops = 0;
  let members = 0;
  for (;;) {
    const page = await shopIdPage(scope, after, pageSize);
    for (const shopId of page) {
      const n = await refreshShopTopSpenders(scope, shopId, now);
      if (n !== null) {
        shops += 1;
        members += n;
      }
    }
    const last = page.at(-1);
    if (!last || page.length < pageSize) return { shops, members };
    after = last;
  }
}
