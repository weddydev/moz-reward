import { Building2, Clock, MapPin, User } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { type ListingCard as Card, type ListingPhoto } from "@/lib/marketplace/feed";
import { priceLabel } from "@/lib/marketplace/listing-fields";
import { categoryIcon } from "./category-icon";
import { nearLabel, postedShort, sellerTypeLabel } from "./view";
import "./market.css";

/**
 * A listing's photo (already sized variants on `cdn.`), or, with none, its category's line-art glyph in gold on the
 * card surface (DESIGN §6.4: no bare placeholder; P4-A close D1). Decorative: the title says what.
 */
export function ListingImage({
  photo,
  sizes,
  eager = false,
  category,
}: {
  photo: ListingPhoto | null;
  sizes: string;
  eager?: boolean;
  category?: string | undefined;
}): React.JSX.Element {
  if (!photo)
    return (
      <span className="m-listing-nophoto" data-testid="listing-nophoto">
        <Icon icon={categoryIcon(category)} size={32} />
      </span>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={photo.url}
      srcSet={photo.srcSet || undefined}
      sizes={sizes}
      alt=""
      width={photo.width}
      height={photo.height}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      {...(eager ? { fetchPriority: "high" as const } : {})}
    />
  );
}

/** "Private seller" / "Business" with its icon (DESIGN §6 badges). */
export function SellerTypeBadge({ type }: { type: "private" | "business" }): React.JSX.Element {
  return (
    <Badge
      tone={type}
      icon={<Icon icon={type === "business" ? Building2 : User} size={14} />}
      data-testid="seller-type"
    >
      {sellerTypeLabel(type)}
    </Badge>
  );
}

/**
 * One listing in the Market grid, similar nearby or a seller's profile (screen 9). The whole card opens the listing;
 * no script of its own. Only what a buyer may see: title, price, area, when, seller type (never the number).
 */
export function ListingCard({
  listing,
  now,
  eager = false,
  preview = false,
  priceText,
}: {
  listing: Card;
  now: number;
  eager?: boolean;
  /** The sell form's live preview (step G2): the same card with no link (the listing doesn't exist yet). */
  preview?: boolean;
  /** Shown instead of the price label (the preview of a price still being typed). */
  priceText?: string;
}): React.JSX.Element {
  return (
    <article
      className="m-offer m-listing-card"
      data-testid={preview ? "sell-preview-card" : "listing-card"}
      data-listing-id={listing.id}
    >
      <span className="m-listing-photo">
        <ListingImage
          photo={listing.photo}
          sizes="(min-width: 1280px) 260px, (min-width: 1024px) 25vw, 50vw"
          eager={eager}
          category={listing.category}
        />
        <span className="m-listing-price" data-testid="listing-price">
          {priceText ?? priceLabel(listing.pricePence)}
        </span>
      </span>
      <div className="m-offer-body flex flex-1 flex-col gap-1">
        <h3 className="m-offer-title m-listing-title">
          {preview ? (
            <span className="[overflow-wrap:anywhere]">{listing.title}</span>
          ) : (
            // No prefetch: a screen of cards would use up the per-IP read limit.
            <TransitionLink
              href={`/market/${listing.id}`}
              prefetch={false}
              direction="forward"
              className="m-offer-link"
            >
              {listing.title}
            </TransitionLink>
          )}
        </h3>
        <p className="m-offer-detail m-listing-meta">
          <span className="inline-flex min-w-0 items-center gap-1">
            <Icon icon={MapPin} size={14} />
            <span className="truncate">{listing.areaLabel}</span>
          </span>
          {listing.distanceM === null ? null : (
            // Its own item: on a narrow card it wraps to the next line instead of being cut off (P4-A close D3).
            <span className="whitespace-nowrap" data-testid="listing-distance">
              {nearLabel(listing.distanceM)}
            </span>
          )}
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <Icon icon={Clock} size={14} />
            {postedShort(listing.postedAt, now)}
          </span>
        </p>
        <span className="mt-auto pt-1">
          <SellerTypeBadge type={listing.sellerType} />
        </span>
      </div>
    </article>
  );
}

/** Listings in the grid: 2 columns on a phone, 3 on a tablet, 4 from the desktop width (DESIGN §15 screen 9). */
export function ListingGrid({
  listings,
  now,
  eager = false,
  testId = "listing-grid",
  label,
}: {
  listings: readonly Card[];
  now: number;
  eager?: boolean;
  testId?: string;
  label?: string;
}): React.JSX.Element {
  return (
    <ul className="m-listing-grid" data-testid={testId} aria-label={label}>
      {listings.map((l, i) => (
        <li key={l.id}>
          <ListingCard listing={l} now={now} eager={eager && i < 2} />
        </li>
      ))}
    </ul>
  );
}
