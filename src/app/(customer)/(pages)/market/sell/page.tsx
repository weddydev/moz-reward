import { emptyDraft } from "@/features/marketplace/sell-model";
import { NotASellerAccount, SellPage } from "@/features/marketplace/SellPage";
import { PortalNotFound } from "@/features/portal/StatePage";
import { londonYearMonth } from "@/lib/age";
import { COUNTRY_CURRENCIES } from "@/lib/money";
import { allowedCountries, demoModeForRequest } from "@/server/demo-mode";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { readOwnAge } from "@/server/services/age";
import { readSetting } from "@/server/services/content-settings";
import { loadSellStanding, marketSellerScope } from "@/server/services/listing-own";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sell an item",
  robots: { index: false, follow: false },
};

/**
 * A new listing (screen 11, P4-01 step G2). Signed-in only (the gate sends a visitor to sign in and back). The
 * photos upload from this page, so it is one of the two Market paths in `UPLOAD_PAGE_PATHS` (CSP `connect-src`).
 */
export default async function Sell(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/sell");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const scope = await marketSellerScope(principal);
  if (!scope) return <NotASellerAccount />;
  const now = new Date();
  const [categories, standing, age, demo] = await Promise.all([
    readSetting("marketplace_categories"),
    loadSellStanding(scope, now),
    readOwnAge(scope),
    demoModeForRequest(),
  ]);
  return (
    <SellPage
      title="Sell an item"
      standing={standing}
      categories={categories}
      initial={emptyDraft()}
      currencies={allowedCountries(demo).map((c) => COUNTRY_CURRENCIES[c])}
      age={{
        today: londonYearMonth(now),
        refusal: !age.adult && age.lockedUntil ? "under_18" : null,
      }}
      now={now.getTime()}
    />
  );
}
