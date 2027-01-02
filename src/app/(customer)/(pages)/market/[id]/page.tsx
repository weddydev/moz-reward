import { Store } from "lucide-react";
import { z } from "zod";
import { ListingDetailPage } from "@/features/marketplace/ListingDetailPage";
import { MarketUkOnly } from "@/features/marketplace/MarketStates";
import type { RevealViewer } from "@/features/marketplace/RevealNumber";
import { PortalNotFound, StatePage } from "@/features/portal/StatePage";
import { londonYearMonth } from "@/lib/age";
import { revealSignInPath } from "@/lib/marketplace/reveal";
import { requireCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { readOwnAge } from "@/server/services/age";
import { readSetting } from "@/server/services/content-settings";
import { marketSellerScope } from "@/server/services/listing-own";
import { loadListingDetail } from "@/server/services/listing-reads";
import { marketOpenTo } from "@/server/services/marketplace-gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Listing", robots: { index: false, follow: false } };

/**
 * One listing (screen 10, P4-01). Live for anyone; the seller's own in any state; "This listing has ended" (state
 * only) for a sold, ended or expired one; the not-found page for anything else (pending, removed, blocked, unknown),
 * so an id tells nothing. Rendered here, never `notFound()`: React error #419 after the loading fallback (`/shops/[id]`).
 */
/** Who is looking, for the contact card (P4-03 plan §7): never the number itself, which only a tap fetches. */
async function revealViewer(
  principal: Principal | null,
  listingId: string,
  own: boolean,
  now: Date,
): Promise<RevealViewer> {
  if (!principal) return { kind: "visitor", signIn: revealSignInPath(listingId) };
  if (own) return { kind: "own" };
  const market = await marketSellerScope(principal);
  if (!market) return { kind: "staff" };
  const age = await readOwnAge(market);
  return {
    kind: "customer",
    adult: age.adult,
    // A refusal keeps no age band, so a locked account sees the under-18 words (the under-13 ones show once).
    refusal: !age.adult && age.lockedUntil ? "under_18" : null,
    today: londonYearMonth(now),
  };
}

export default async function Listing({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/[id]");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const id = z.uuid().safeParse((await params).id);
  const viewer = principal ? await requireCustomer(principal) : null;
  if (viewer && !(await marketOpenTo(viewer))) return <MarketUkOnly />;
  const now = new Date();
  const view = id.success ? await loadListingDetail(viewer, id.data, now) : null;
  if (!view) return <PortalNotFound portal="customer" back="/market" />;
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
  const [categories, reveal] = await Promise.all([
    readSetting("marketplace_categories"),
    revealViewer(principal, view.listing.id, view.listing.own, now),
  ]);
  return (
    <ListingDetailPage
      listing={view.listing}
      seller={view.seller}
      similar={view.similar}
      categories={categories}
      signedIn={viewer !== null}
      reveal={reveal}
      now={now.getTime()}
    />
  );
}
