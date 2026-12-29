import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { CoverPhoto } from "@/components/ui/CoverPhoto";
import { ShopCoin } from "@/components/ui/ShopCoin";
import { HappyHourBadge } from "@/features/happy-hour/HappyHourBadge";
import { endLabel } from "@/features/offers/when";
import { hasWindows } from "@/lib/loyalty/happy-hour";
import { limitsText } from "@/lib/offers/claims";
import { FEATURED_LABEL } from "@/lib/offers/feed";
import type { OfferDetail } from "@/server/services/offers-feed";
import { Ends } from "./Ends";
import { OfferBanner } from "./OfferBanner";
import { SaveButton } from "./Saved";
import "./offers-feed.css";

const LOGO = 48;

export type OfferBodyData = Omit<OfferDetail, "more" | "featured">;

/** An offer as its page shows it. The shop's builder previews it with this too, so the two can't differ. */
export function OfferBody({
  offer,
  now,
  shopLine,
  status,
  claim,
  links,
  featured = false,
  phone = false,
}: {
  offer: OfferBodyData;
  /** The render's server time (ISO). */
  now: string;
  /** Category, town, distance. */
  shopLine: React.ReactNode;
  status?: React.ReactNode;
  claim: React.ReactNode;
  links?: React.ReactNode;
  /** The shop is in a running Featured slot (P3-13; COMPLIANCE §6: a paid placement is always labelled). */
  featured?: boolean;
  /** The phone layout at any window width (the preview). */
  phone?: boolean;
}): React.JSX.Element {
  return (
    <div
      className={
        phone
          ? "flex flex-col gap-6"
          : "flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-10"
      }
    >
      <span className="m-offer-banner">
        <OfferBanner offer={offer} sizes="(min-width: 1024px) 520px, 100vw" eager />
      </span>
      <div className="flex min-w-0 flex-col gap-5">
        {hasWindows(offer.happyHours) ? (
          // P3-09: the shop's happy hour beside its Featured label, judged on the server's clock at render.
          <HappyHourBadge
            happyHours={offer.happyHours}
            serverNow={now}
            row={{
              className: "-mb-3 flex flex-wrap gap-1",
              leading: featured ? (
                <span data-testid="offer-featured">
                  <Badge tone="featured">{FEATURED_LABEL}</Badge>
                </span>
              ) : null,
            }}
          />
        ) : featured ? (
          <span className="-mb-3" data-testid="offer-featured">
            <Badge tone="featured">{FEATURED_LABEL}</Badge>
          </span>
        ) : null}
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">{offer.title}</h1>
          <span className="shrink-0">
            <SaveButton offerId={offer.id} title={offer.title} />
          </span>
        </div>
        <div className="flex items-center gap-3" data-testid="offer-shop">
          <span className="size-12 shrink-0 overflow-hidden rounded-full">
            {offer.shopLogoUrl ? (
              <CoverPhoto
                src={offer.shopLogoUrl}
                size={LOGO}
                eager
                fallback={<ShopCoin name={offer.shopName} size={LOGO} />}
              />
            ) : (
              <ShopCoin name={offer.shopName} size={LOGO} />
            )}
          </span>
          <div className="flex min-w-0 flex-col items-start gap-1">
            <p className="text-body font-semibold break-words">{offer.shopName}</p>
            <p className="text-small text-ink-2">{shopLine}</p>
            {status}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-body font-semibold" data-testid="offer-page-validity">
            {offer.kind === "daily_drop" ? (
              <Ends offer={offer} now={now} />
            ) : (
              `Valid until ${endLabel(new Date(offer.endsAt), offer.country)}`
            )}
          </p>
          <p className="text-small text-ink-2" data-testid="offer-limits">
            {limitsText(offer)}
          </p>
        </div>
        <p className="text-body text-ink-2 break-words whitespace-pre-line">{offer.description}</p>
        {claim}
        {links}
        {offer.terms ? (
          <Card className="flex flex-col gap-2 p-5" data-testid="offer-page-terms">
            <h2 className="text-h3">Terms</h2>
            <p className="text-small text-ink-2 break-words whitespace-pre-line">{offer.terms}</p>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
