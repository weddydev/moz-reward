import { Tag } from "lucide-react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { lastDayText } from "@/lib/offers/countdown";
import type { OfferCard } from "@/lib/offers/feed";

/**
 * The shop landing's "Today's offer": one line that opens it (screen 1). A light page: no photo, and a date
 * instead of the countdown, so it sends no script.
 */
export function TodaysOffer({ offer }: { offer: OfferCard }): React.JSX.Element {
  return (
    <Link
      href={`/offers/${offer.id}`}
      prefetch={false}
      className="m-placed m-card pressable flex items-start gap-3 p-4"
      data-testid="landing-offer"
    >
      <Icon icon={Tag} className="text-gold-deep mt-0.5" />
      <span className="flex min-w-0 flex-col">
        <span className="text-caption text-ink-2">
          {offer.kind === "daily_drop" ? "Today’s Drop" : "Today’s offer"}
        </span>
        <span className="text-body font-semibold break-words">{offer.title}</span>
        <span className="text-small text-ink-2">
          {offer.soldOut ? "All claimed" : lastDayText(offer.endsAt, offer.country)}
        </span>
      </span>
    </Link>
  );
}
