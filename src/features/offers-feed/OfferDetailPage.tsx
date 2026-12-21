import { ChevronLeft, Navigation, Phone } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import { areaLine, knownStatusLabel } from "@/features/landing/view";
import { ReportButton } from "@/features/moderation/ReportButton";
import { ClaimFlow } from "@/features/offer-claims/ClaimFlow";
import { directionsUrl, telHref } from "@/lib/shop-links";
import type { ShopLandingData } from "@/server/repos/shops";
import type { OfferDetail } from "@/server/services/offers-feed";
import type { ClaimPanel } from "@/server/services/own-offers";
import { Distance } from "./Distance";
import { WhileRunning } from "./Ends";
import { OfferStrip } from "./FeedCard";
import { OfferBody } from "./OfferBody";
import { SavedOffers } from "./Saved";
import { signInTo } from "./sign-in";

/** One offer, screen 8 (DESIGN §15, PRODUCT §8). Only offers this viewer may have get here. */
export function OfferDetailPage({
  offer,
  shop,
  savedIds,
  signedIn,
  claim,
  now,
}: {
  offer: OfferDetail;
  /** The shop's public profile (open status, phone, address); null if it can't be read. */
  shop: Extract<ShopLandingData, { kind: "live" }> | null;
  savedIds: readonly string[];
  signedIn: boolean;
  /** What this customer can do with it (null: a visitor). */
  claim: ClaimPanel | null;
  now: Date;
}): React.JSX.Element {
  const at = now.toISOString();
  const status = shop ? knownStatusLabel(shop, now, shop.shop.country) : null;
  const location = shop?.shop.location ?? null;
  const directions = directionsUrl(location);
  const tel = telHref(shop?.shop.phone ?? null);
  return (
    <SavedOffers signedIn={signedIn} initial={savedIds}>
      <div
        data-page="offer"
        className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-4 pb-8 lg:max-w-[1120px] lg:px-8 lg:pt-8"
      >
        <TransitionLink
          href="/offers"
          direction="back"
          className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
        >
          <Icon icon={ChevronLeft} size={18} /> Offers
        </TransitionLink>
        <OfferBody
          offer={offer}
          featured={offer.featured}
          now={at}
          shopLine={
            <>
              {shop ? areaLine(shop.shop.category, shop.shop.town) : offer.town}
              {location ? <Distance to={location} /> : null}
            </>
          }
          status={status ? <Badge tone={status.tone}>{status.text}</Badge> : null}
          claim={
            <WhileRunning endsAt={offer.endsAt} now={at}>
              {claim ? (
                <ClaimFlow
                  offerId={offer.id}
                  step={claim.step}
                  memberId={claim.memberId}
                  shopName={offer.shopName}
                  shopCode={offer.shopCode}
                  country={offer.country}
                />
              ) : offer.soldOut ? (
                <p className="m-note" data-testid="claim-closed" data-step="all-claimed">
                  All claimed. This offer has run out.
                </p>
              ) : (
                <TransitionLink
                  href={signInTo(offer.id)}
                  prefetch={false}
                  className={buttonClasses({ block: true })}
                  data-testid="offer-claim"
                >
                  Sign in to claim
                </TransitionLink>
              )}
            </WhileRunning>
          }
          links={
            directions || tel ? (
              <div className="flex flex-wrap gap-2">
                {directions ? (
                  <a
                    href={directions}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClasses({ variant: "orbit" })}
                  >
                    <Icon icon={Navigation} size={18} /> Directions
                  </a>
                ) : null}
                {tel ? (
                  <a href={tel} className={buttonClasses({ variant: "orbit" })}>
                    <Icon icon={Phone} size={18} /> Call
                  </a>
                ) : null}
              </div>
            ) : null
          }
        />
        {signedIn ? <ReportButton target={{ kind: "offer", targetId: offer.id }} /> : null}
        {offer.more.length > 0 ? (
          <section className="flex flex-col gap-2" data-testid="offer-more">
            <h2 className="text-h2 break-words">More from {offer.shopName}</h2>
            <OfferStrip
              label={`More from ${offer.shopName}`}
              offers={offer.more}
              now={at}
              showShop={false}
            />
          </section>
        ) : null}
      </div>
    </SavedOffers>
  );
}
