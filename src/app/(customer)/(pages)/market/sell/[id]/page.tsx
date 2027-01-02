import { z } from "zod";
import { MarketUkOnly, NotASellerAccount } from "@/features/marketplace/MarketStates";
import { priceInputOf } from "@/features/marketplace/sell-model";
import { SellPage } from "@/features/marketplace/SellPage";
import { PortalNotFound } from "@/features/portal/StatePage";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { readSetting } from "@/server/services/content-settings";
import {
  loadListingEditor,
  loadSellStanding,
  marketSellerScope,
} from "@/server/services/listing-own";
import { marketOpenTo } from "@/server/services/marketplace-gate";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Edit listing",
  robots: { index: false, follow: false },
};

/**
 * The seller's edit of one of their own open listings (P4-01 step G2). Anyone else's id, a missing one, or one that
 * is sold, ended or removed: the not-found page (one answer, no hint). The form starts from the stored values and
 * the version read here; the contact number stays sealed (never sent to the page) unless a new one is typed.
 */
export default async function EditListing({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/sell/[id]");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const scope = await marketSellerScope(principal);
  if (!scope) return <NotASellerAccount />;
  if (!(await marketOpenTo(scope))) return <MarketUkOnly />;
  const id = z.uuid().safeParse((await params).id);
  const now = new Date();
  const [values, categories, standing] = await Promise.all([
    id.success ? loadListingEditor(scope, id.data.toLowerCase()) : null,
    readSetting("marketplace_categories"),
    loadSellStanding(scope, now),
  ]);
  if (!values) return <PortalNotFound portal="customer" back="/market" />;
  return (
    <SellPage
      title="Edit listing"
      standing={standing}
      categories={categories}
      initial={{
        title: values.title,
        description: values.description,
        price: priceInputOf(values.pricePence),
        currency: values.currency,
        category: values.category,
        phone: "",
        phoneHidden: values.phoneHidden,
        area: values.areaLabel,
        sellerType: values.sellerType,
        businessName: values.businessName ?? "",
        businessAddress: values.businessAddress ?? "",
        rulesAccepted: false,
        photos: values.photos,
      }}
      edit={{ listingId: values.id, version: values.version }}
      now={now.getTime()}
    />
  );
}
