import { Tag } from "lucide-react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import type { OfferCard } from "@/lib/offers/feed";
import { Ends } from "./Ends";

/** The shop landing's "Today's offer": one line that opens it (screen 1; a light page, so no photo). */
export function TodaysOffer({ offer, now }: { offer: OfferCard; now: Date }): React.JSX.Element {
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
          <Ends offer={offer} now={now.toISOString()} />
        </span>
      </span>
    </Link>
  );
}
