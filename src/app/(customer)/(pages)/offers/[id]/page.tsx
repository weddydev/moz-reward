import { TagIcon } from "lucide-react";
import { z } from "zod";
import { OfferDetailPage } from "@/features/offers-feed/OfferDetailPage";
import { StatePage } from "@/features/portal/StatePage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { loadOfferDetail, loadSavedIds } from "@/server/services/offers-feed";
import { loadClaimPanel } from "@/server/services/own-offers";
import { loadShopLanding } from "@/server/services/shop-landing";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offer", robots: { index: false, follow: false } };

/**
 * One offer (P3-05). Over, removed, unknown, 18+ or not for this viewer: the same page, so an id tells nothing.
 * Rendered here, never `notFound()`: React error #419 after the loading fallback (see `/shops/[id]`).
 */
export default async function Offer({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/offers/[id]");
  const id = z.uuid().safeParse((await params).id);
  const viewer = principal ? await requireCustomer(principal) : null;
  const now = new Date();
  const offer = id.success ? await loadOfferDetail(viewer, id.data, now) : null;
  if (!offer)
    return (
      <StatePage
        page="offer-gone"
        icon={TagIcon}
        title="This offer is no longer available"
        message="It may have ended. There are more offers to look at."
        action={{ href: "/offers", label: "See all offers" }}
      />
    );
  const [landing, savedIds, claim] = await Promise.all([
    loadShopLanding(offer.shopCode),
    loadSavedIds(viewer, [offer, ...offer.more]),
    viewer ? loadClaimPanel(viewer, offer.id) : null,
  ]);
  return (
    <OfferDetailPage
      offer={offer}
      shop={landing.kind === "live" ? landing : null}
      savedIds={savedIds}
      signedIn={viewer !== null}
      claim={claim}
      now={now}
    />
  );
}
