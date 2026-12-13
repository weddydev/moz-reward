import type { OfferCard } from "@/lib/offers/feed";
import { OfferStrip } from "./FeedCard";
import { SavedOffers } from "./Saved";

/** The shop page's offers carousel (screen 4, C-74). The page leaves it out when the shop has none. */
export function ShopOffers({
  offers,
  savedIds,
  now,
}: {
  offers: readonly OfferCard[];
  savedIds: readonly string[];
  now: Date;
}): React.JSX.Element {
  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby="shop-offers"
      data-testid="shop-offers"
    >
      <h2 id="shop-offers" className="text-h2">
        Offers
      </h2>
      <SavedOffers signedIn initial={savedIds}>
        {/* Above the vault on a phone: the first cards' photos load at once; the cover keeps the high priority. */}
        <OfferStrip label="Offers" offers={offers} now={now.toISOString()} eager showShop={false} />
      </SavedOffers>
    </section>
  );
}
