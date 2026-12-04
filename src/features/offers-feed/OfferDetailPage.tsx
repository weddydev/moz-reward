import { ChevronLeft, Navigation, Phone } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { ShopCoin, ShopImage } from "@/components/ui/ShopImage";
import { areaLine, statusLabel } from "@/features/landing/view";
import { ClaimFlow } from "@/features/offer-claims/ClaimFlow";
import { endLabel } from "@/features/offers/when";
import { openStatus } from "@/lib/open-status";
import { directionsUrl, telHref } from "@/lib/shop-links";
import { londonDate } from "@/lib/time";
import type { ShopLandingData } from "@/server/repos/shops";
import type { OfferDetail } from "@/server/services/offers-feed";
import type { ClaimPanel } from "@/server/services/own-offers";
import { Distance } from "./Distance";
import { Ends, WhileRunning } from "./Ends";
import { OfferStrip } from "./FeedCard";
import { OfferBanner } from "./OfferBanner";
import { SaveButton, SavedOffers } from "./Saved";
import { signInTo } from "./sign-in";

const LOGO = 48;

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
  const status = shop ? statusLabel(openStatus(shop, now), londonDate(now)) : null;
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
        <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-10">
          <span className="m-offer-banner">
            <OfferBanner offer={offer} sizes="(min-width: 1024px) 520px, 100vw" eager />
          </span>
          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex items-start justify-between gap-4">
              <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">{offer.title}</h1>
              <span className="shrink-0">
                <SaveButton offerId={offer.id} title={offer.title} />
              </span>
            </div>
            <div className="flex items-center gap-3" data-testid="offer-shop">
              <span className="size-12 shrink-0 overflow-hidden rounded-full">
                {offer.shopLogoUrl ? (
                  <ShopImage src={offer.shopLogoUrl} size={LOGO} eager />
                ) : (
                  <ShopCoin name={offer.shopName} size={LOGO} />
                )}
              </span>
              <div className="flex min-w-0 flex-col items-start gap-1">
                <p className="text-body font-semibold break-words">{offer.shopName}</p>
                <p className="text-small text-ink-2">
                  {shop ? areaLine(shop.shop.category, shop.shop.town) : offer.town}
                  {location ? <Distance to={location} /> : null}
                </p>
                {status ? <Badge tone={status.tone}>{status.text}</Badge> : null}
              </div>
            </div>
            <p className="text-body font-semibold" data-testid="offer-validity">
              {offer.kind === "daily_drop" ? (
                <Ends offer={offer} now={at} />
              ) : (
                `Valid until ${endLabel(new Date(offer.endsAt))}`
              )}
            </p>
            <p className="text-body text-ink-2 break-words whitespace-pre-line">
              {offer.description}
            </p>
            <WhileRunning endsAt={offer.endsAt} now={at}>
              {claim ? (
                <ClaimFlow
                  offerId={offer.id}
                  step={claim.step}
                  memberId={claim.memberId}
                  shopName={offer.shopName}
                  shopCode={offer.shopCode}
                />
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
            {directions || tel ? (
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
            ) : null}
            {offer.terms ? (
              <Card className="flex flex-col gap-2 p-5" data-testid="offer-terms">
                <h2 className="text-h3">Terms</h2>
                <p className="text-small text-ink-2 break-words whitespace-pre-line">
                  {offer.terms}
                </p>
              </Card>
            ) : null}
          </div>
        </div>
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
