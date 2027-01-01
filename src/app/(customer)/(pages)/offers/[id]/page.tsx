import { TagIcon } from "lucide-react";
import { z } from "zod";
import { PrivateOfferPage } from "@/features/offer-claims/PrivateOfferPage";
import { OfferDetailPage } from "@/features/offers-feed/OfferDetailPage";
import { StatePage } from "@/features/portal/StatePage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { loadOfferDetail, loadSavedIds } from "@/server/services/offers-feed";
import { loadClaimPanel, loadOwnPrivateOffer } from "@/server/services/own-offers";
import { loadShopLandingFor } from "@/server/services/shop-landing";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offer", robots: { index: false, follow: false } };

/**
 * One offer (P3-05), or the viewer's own private offer (fix-qa-1212 Owner 2). Over, removed, unknown, 18+ or not for
 * this viewer: the same page, so an id tells nothing.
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
  // fix-qa-1212 Owner 2: a private offer's notification opens here; only its recipient gets it, anyone else the same
  // "no longer available" page as for an unknown id.
  const own =
    !offer && viewer && id.success ? await loadOwnPrivateOffer(viewer, id.data, now) : null;
  if (own) return <PrivateOfferPage page={own} />;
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
    loadShopLandingFor(viewer, offer.shopCode),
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
