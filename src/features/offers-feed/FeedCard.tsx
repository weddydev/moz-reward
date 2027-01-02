import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { HappyHourBadge } from "@/features/happy-hour/HappyHourBadge";
import { cx } from "@/lib/cx";
import { hasWindows } from "@/lib/loyalty/happy-hour";
import { distanceLabel, FEATURED_LABEL, type OfferCard } from "@/lib/offers/feed";
import { Ends } from "./Ends";
import { OfferBanner } from "./OfferBanner";
import { SaveButton } from "./Saved";
import "./offers-feed.css";

/**
 * Cards whose photos load at once in a strip or the list: the first screen's (a strip's 300 px cards show four
 * side by side on a desktop, the list's first row is three wide). Later ones stay lazy (fix-qa-1212 Customer 3).
 */
export const FIRST_SCREEN_CARDS = 4;

/**
 * One offer in the feed, a strip or a shop's carousel. The whole card opens the offer; the heart saves it. No
 * "use client": the strips render on the server and send no script for the card itself
 * (only the heart, the clock and the photo's check, `PhotoGuard`, run in the browser).
 */
export function FeedCard({
  offer,
  now,
  featured = false,
  lead = false,
  eager = false,
  priority = false,
  showShop = true,
}: {
  offer: OfferCard;
  /** The render's server time (ISO). */
  now: string;
  featured?: boolean;
  /** The large first card of the Featured block on a wide screen. */
  lead?: boolean;
  /** On the first screen: the photo is asked for at once. */
  eager?: boolean;
  /** The page's first photo: high fetch priority. */
  priority?: boolean;
  /** Off on the shop's own page. */
  showShop?: boolean;
}): React.JSX.Element {
  const place = offer.distanceM === null ? offer.town : distanceLabel(offer.distanceM);
  return (
    <article
      className="m-offer m-feed-card"
      data-testid="feed-offer"
      data-offer-id={offer.id}
      data-featured={featured ? "" : undefined}
    >
      <span className="m-offer-photo">
        <OfferBanner
          offer={offer}
          sizes={`${lead ? "(min-width: 1280px) 640px, " : ""}(min-width: 1024px) 320px, (min-width: 640px) 50vw, 100vw`}
          eager={eager}
          priority={priority}
        />
      </span>
      <div className="m-offer-body flex flex-1 flex-col gap-1">
        {hasWindows(offer.happyHours) ? (
          // P3-09: the shop's happy hour, judged on the server's clock at render.
          <HappyHourBadge
            happyHours={offer.happyHours}
            serverNow={now}
            row={{
              className: "flex flex-wrap gap-1",
              leading: featured ? <Badge tone="featured">{FEATURED_LABEL}</Badge> : null,
            }}
          />
        ) : featured ? (
          <span>
            <Badge tone="featured">{FEATURED_LABEL}</Badge>
          </span>
        ) : null}
        <h3 className="m-offer-title">
          {/* No prefetch: a screen of cards would use up the per-IP limit a shop's customers share. */}
          <TransitionLink
            href={`/offers/${offer.id}`}
            prefetch={false}
            direction="forward"
            className="m-offer-link"
          >
            {offer.title}
          </TransitionLink>
        </h3>
        {showShop ? (
          <p className="m-offer-detail break-words">
            {place ? `${offer.shopName} · ${place}` : offer.shopName}
          </p>
        ) : null}
        <p className="m-offer-detail mt-auto">
          {offer.soldOut ? "All claimed" : <Ends offer={offer} now={now} />}
        </p>
      </div>
      <span className="m-feed-save">
        <SaveButton offerId={offer.id} title={offer.title} small />
      </span>
    </article>
  );
}

/** Offers side by side, scrolling sideways: Today's Drops, a shop's offers. */
export function OfferStrip({
  label,
  offers,
  now,
  featured = false,
  eager = false,
  priority = false,
  showShop = true,
}: {
  label: string;
  offers: readonly OfferCard[];
  now: string;
  featured?: boolean;
  /** On the first screen: the first cards' photos load at once (`FIRST_SCREEN_CARDS`). */
  eager?: boolean;
  /** The page's first photos: the first card's at high fetch priority. */
  priority?: boolean;
  showShop?: boolean;
}): React.JSX.Element {
  return (
    <ul className={cx("m-feed-strip", featured && "m-feed-featured")} aria-label={label}>
      {offers.map((offer, i) => (
        <li key={offer.id}>
          <FeedCard
            offer={offer}
            now={now}
            featured={featured}
            lead={featured && i === 0}
            eager={eager && i < FIRST_SCREEN_CARDS}
            priority={priority && i === 0}
            showShop={showShop}
          />
        </li>
      ))}
    </ul>
  );
}
