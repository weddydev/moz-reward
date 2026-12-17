import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Icon } from "@/components/ui/Icon";
import type { SellerProfile } from "@/server/services/listing-reads";
import { ListingGrid } from "./ListingCard";
import { SellerCardView } from "./ListingDetailPage";
import { MarketDraftNotice } from "./MarketDraftNotice";
import { SafetyBanner } from "./MarketPage";
import { MarketPolicyLinks } from "./MarketPolicyLinks";
import { SellerActions } from "./SellerActions";

/**
 * A seller's profile (PRODUCT §13): first name + initial (or the business name), seller type, member since, live
 * listings; Report and Block. Addressed by the seller's random code, never an account id.
 */
export function SellerProfilePage({
  profile,
  signedIn,
  now,
}: {
  profile: SellerProfile;
  signedIn: boolean;
  now: number;
}): React.JSX.Element {
  // The viewer's own profile has no Report or Block.
  const { seller, listings, own } = profile;
  return (
    <div
      data-page="seller"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-4 pb-8 md:max-w-none md:px-8 lg:max-w-[1200px] lg:pt-8"
    >
      <TransitionLink
        href="/market"
        direction="back"
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Market
      </TransitionLink>
      <h1 className="sr-only">{seller.name}</h1>
      <div className="flex flex-col gap-4 lg:max-w-[560px]">
        <SellerCardView seller={seller} link={false} />
        {own ? null : (
          <SellerActions
            target={{ sellerCode: seller.code }}
            sellerName={seller.name}
            about="seller"
            signedIn={signedIn}
            returnTo={`/market/sellers/${seller.code}`}
          />
        )}
      </div>
      <SafetyBanner compact />
      <MarketDraftNotice />
      <section className="flex flex-col gap-3">
        <h2 className="text-h2">Listings from {seller.name}</h2>
        <ListingGrid listings={listings} now={now} eager testId="seller-listings" />
      </section>
      <MarketPolicyLinks />
    </div>
  );
}
