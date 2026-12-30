import { CalendarDays, ChevronLeft, ChevronRight, Clock, MapPin, ShieldCheck } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { cardClasses } from "@/components/ui/card-classes";
import { Icon } from "@/components/ui/Icon";
import { InitialsAvatar } from "@/components/ui/InitialsAvatar";
import type { MarketplaceCategory } from "@/lib/content-settings";
import { formatMonthYear } from "@/lib/format-date";
import type { ListingCard as ListingCardData } from "@/lib/marketplace/feed";
import type { ListingStatus } from "@/lib/marketplace/listing-fields";
import { priceLabel } from "@/lib/marketplace/listing-fields";
import type { ListingDetail, SellerCard } from "@/server/services/listing-reads";
import { ListingGrid, ListingImage, SellerTypeBadge } from "./ListingCard";
import { ListingGallery } from "./ListingGallery";
import { MarketDraftNotice } from "./MarketDraftNotice";
import { MarketPolicyLinks } from "./MarketPolicyLinks";
import { RevealNumber, type RevealViewer } from "./RevealNumber";
import { SellerActions } from "./SellerActions";
import { categoryLabel, postedLabel } from "./view";

const OWN_STATUS: Record<ListingStatus, string> = {
  pending_review: "Under review. Buyers can't see it yet.",
  active: "Live. Buyers can see it.",
  sold: "Marked as sold. Buyers can't see it any more.",
  ended: "Ended. Buyers can't see it any more.",
  removed: "Removed by our moderators. Buyers can't see it.",
};

/** The seller's card on a listing (screen 10): name, type and member since, opening their profile. */
export function SellerCardView({
  seller,
  link = true,
}: {
  seller: SellerCard;
  link?: boolean;
}): React.JSX.Element {
  const body = (
    <>
      <InitialsAvatar name={seller.name} size={56} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-h3 [overflow-wrap:anywhere]" data-testid="seller-name">
          {seller.name}
        </span>
        <span>
          <SellerTypeBadge type={seller.sellerType} />
        </span>
        <span className="text-small text-ink-2 inline-flex items-center gap-1">
          <Icon icon={CalendarDays} size={14} /> Member since{" "}
          {formatMonthYear(new Date(seller.memberSince))}
        </span>
      </span>
    </>
  );
  return (
    <div className={cardClasses("placed", "p-4")} data-testid="seller-card">
      {link ? (
        <TransitionLink
          href={`/market/sellers/${seller.code}`}
          prefetch={false}
          direction="forward"
          className="flex items-center gap-4"
        >
          {/* Named by what it shows, then where it goes: a label in its place would hide the rest (WCAG 2.5.3). */}
          {body}
          <span className="sr-only">View profile</span>
          <Icon icon={ChevronRight} size={20} />
        </TransitionLink>
      ) : (
        <div className="flex items-center gap-4">{body}</div>
      )}
    </div>
  );
}

/** The listing page's safety tips (PRODUCT §13: safety tips on every listing). */
function SafetyTips(): React.JSX.Element {
  return (
    <aside
      className="bg-champagne text-ink flex gap-3 rounded-lg p-4"
      data-testid="listing-safety"
      aria-labelledby="listing-safety-title"
    >
      <Icon icon={ShieldCheck} size={24} className="mt-0.5" />
      <div className="flex flex-col gap-1">
        <h2 id="listing-safety-title" className="text-h3">
          Stay safe on Moz Rewards
        </h2>
        <ul className="text-small list-disc pl-4">
          <li>Meet in a public place, like a café or a busy street.</li>
          <li>Check the item before you pay.</li>
          <li>Never pay in advance or share bank or card details.</li>
        </ul>
      </div>
    </aside>
  );
}

/** One listing, screen 10 (DESIGN §15, PRODUCT §13). Only listings this viewer may see get here. */
export function ListingDetailPage({
  listing,
  seller,
  similar,
  categories,
  signedIn,
  reveal,
  now,
}: {
  listing: ListingDetail;
  seller: SellerCard | null;
  similar: readonly ListingCardData[];
  categories: readonly MarketplaceCategory[];
  signedIn: boolean;
  /** Who is looking, for the contact card (P4-03); never the number, which only a tap fetches. */
  reveal: RevealViewer;
  now: number;
}): React.JSX.Element {
  const category = categoryLabel(listing.category, categories);
  return (
    <div
      data-page="listing"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-4 pb-8 lg:max-w-[1200px] lg:px-8 lg:pt-8"
    >
      <TransitionLink
        href="/market"
        direction="back"
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Market
      </TransitionLink>
      <MarketDraftNotice />
      {listing.own ? (
        <p className="m-note" role="status" data-testid="listing-own-status">
          This is your listing.{" "}
          {listing.currency === "GBP" || listing.status !== "active"
            ? OWN_STATUS[listing.status]
            : "Not shown: the Market is UK only. You can delete it from My listings."}
        </p>
      ) : null}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start lg:gap-10">
        {listing.photos.length > 0 ? (
          <ListingGallery photos={listing.photos} title={listing.title} />
        ) : (
          // No photo: the category's glyph as a short banner (P4-A close D1), drawn here so the gallery's client code
          // carries no icon set (P4-10 criterion 6).
          <div className="m-listing-gallery m-listing-gallery-empty" data-testid="listing-gallery">
            <ListingImage photo={null} sizes="100vw" category={listing.category} />
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-2">
            <p className="text-display font-display" data-testid="listing-detail-price">
              {priceLabel(listing.pricePence, listing.currency)}
            </p>
            <h1 className="text-h1 [overflow-wrap:anywhere]">{listing.title}</h1>
            <span>
              <Badge tone="neutral" data-testid="listing-category">
                {category}
              </Badge>
            </span>
            <p className="text-small text-ink-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <Icon icon={MapPin} size={16} /> {listing.areaLabel}
              </span>
              <span className="inline-flex items-center gap-1">
                <Icon icon={Clock} size={16} /> {postedLabel(listing.postedAt, now)}
              </span>
            </p>
          </div>
          <div className={cardClasses("placed", "p-4")}>
            <p
              className="text-body [overflow-wrap:anywhere] whitespace-pre-line"
              data-testid="listing-description"
            >
              {listing.description}
            </p>
          </div>
          {listing.sellerType === "business" && listing.businessName ? (
            <div
              className={cardClasses("placed", "flex flex-col gap-1 p-4")}
              data-testid="listing-business"
            >
              <p className="text-small font-semibold">{listing.businessName}</p>
              {listing.businessAddress ? (
                <p className="text-small text-ink-2 [overflow-wrap:anywhere] whitespace-pre-line">
                  {listing.businessAddress}
                </p>
              ) : null}
            </div>
          ) : null}
          {seller ? <SellerCardView seller={seller} /> : null}
          {seller || listing.own ? (
            <RevealNumber listingId={listing.id} viewer={reveal} hidden={listing.phoneHidden} />
          ) : null}
          <SafetyTips />
          {!listing.own && seller ? (
            <SellerActions
              target={{ listingId: listing.id }}
              sellerName={seller.name}
              about="listing"
              signedIn={signedIn}
              returnTo={`/market/${listing.id}`}
            />
          ) : null}
        </div>
      </div>
      {similar.length > 0 ? (
        <section className="flex flex-col gap-3" data-testid="listing-similar">
          <h2 className="text-h2">Similar near you</h2>
          <ListingGrid listings={similar} now={now} testId="listing-similar-grid" />
        </section>
      ) : null}
      <MarketPolicyLinks />
    </div>
  );
}
