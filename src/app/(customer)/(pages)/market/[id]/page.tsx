import { Store } from "lucide-react";
import { z } from "zod";
import { ListingDetailPage } from "@/features/marketplace/ListingDetailPage";
import { PortalNotFound, StatePage } from "@/features/portal/StatePage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { readSetting } from "@/server/services/content-settings";
import { loadListingDetail } from "@/server/services/listing-reads";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Listing", robots: { index: false, follow: false } };

/**
 * One listing (screen 10, P4-01). Live for anyone; the seller's own in any state; "This listing has ended" (state
 * only) for a sold, ended or expired one; the not-found page for anything else (pending, removed, blocked, unknown),
 * so an id tells nothing. Rendered here, never `notFound()`: React error #419 after the loading fallback (`/shops/[id]`).
 */
export default async function Listing({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/[id]");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const id = z.uuid().safeParse((await params).id);
  const viewer = principal ? await requireCustomer(principal) : null;
  const now = new Date();
  const view = id.success ? await loadListingDetail(viewer, id.data, now) : null;
  if (!view) return <PortalNotFound portal="customer" />;
  if (view.kind === "ended")
    return (
      <StatePage
        page="listing-ended"
        icon={Store}
        title="This listing has ended"
        message="The seller sold it or took it down. There are more listings to look at."
        action={{ href: "/market", label: "Back to the Market" }}
      />
    );
  const categories = await readSetting("marketplace_categories");
  return (
    <ListingDetailPage
      listing={view.listing}
      seller={view.seller}
      similar={view.similar}
      categories={categories}
      signedIn={viewer !== null}
      now={now.getTime()}
    />
  );
}
