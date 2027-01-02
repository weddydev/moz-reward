import { MarketPage } from "@/features/marketplace/MarketPage";
import { MarketUkOnly } from "@/features/marketplace/MarketStates";
import { marketQueryOf } from "@/features/marketplace/view";
import { PortalNotFound } from "@/features/portal/StatePage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { readSetting } from "@/server/services/content-settings";
import { loadMarketFeed } from "@/server/services/listing-reads";
import { marketOpenTo } from "@/server/services/marketplace-gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Market" };

/**
 * The Market (screen 9, P4-01): `?q=` searches, `?c=` picks a category; a place never reaches the URL (near me is a
 * POST). Flag off: the layout answered a real 404 already; a client navigation lands on the in-shell not-found page.
 */
export default async function Market({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const categories = await readSetting("marketplace_categories");
  const query = marketQueryOf(await searchParams, categories);
  const viewer = principal ? await requireCustomer(principal) : null;
  if (viewer && !(await marketOpenTo(viewer))) return <MarketUkOnly />;
  const now = new Date();
  const page = await loadMarketFeed(viewer, { ...query, cursor: null }, now);
  return (
    <MarketPage
      query={query}
      page={page}
      categories={categories}
      signedIn={viewer !== null}
      now={now.getTime()}
    />
  );
}
