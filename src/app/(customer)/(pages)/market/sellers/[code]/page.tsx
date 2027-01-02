import { MarketUkOnly } from "@/features/marketplace/MarketStates";
import { SellerProfilePage } from "@/features/marketplace/SellerProfilePage";
import { PortalNotFound } from "@/features/portal/StatePage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { loadSellerProfile } from "@/server/services/listing-reads";
import { marketOpenTo } from "@/server/services/marketplace-gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Seller", robots: { index: false, follow: false } };

/**
 * A seller's profile by their random code (P4-01, plan §9 MUST 7). The not-found page for an unknown code, a seller
 * with no live listing for this viewer, a block either way or a closed account: the profile is no user directory.
 */
export default async function Seller({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/sellers/[code]");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const viewer = principal ? await requireCustomer(principal) : null;
  if (viewer && !(await marketOpenTo(viewer))) return <MarketUkOnly />;
  const now = new Date();
  const profile = await loadSellerProfile(viewer, (await params).code);
  if (!profile) return <PortalNotFound portal="customer" back="/market" />;
  return <SellerProfilePage profile={profile} signedIn={viewer !== null} now={now.getTime()} />;
}
