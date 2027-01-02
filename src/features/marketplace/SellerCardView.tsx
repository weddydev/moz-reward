import { CalendarDays, ChevronRight } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { cardClasses } from "@/components/ui/card-classes";
import { Icon } from "@/components/ui/Icon";
import { InitialsAvatar } from "@/components/ui/InitialsAvatar";
import { formatMonthYear } from "@/lib/format-date";
import type { SellerCard } from "@/server/services/listing-reads";
import { SellerTypeBadge } from "./ListingCard";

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
