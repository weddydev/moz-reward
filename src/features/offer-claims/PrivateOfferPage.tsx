import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Icon } from "@/components/ui/Icon";
import type { OwnPrivateOfferPage } from "@/server/services/own-offers";
import { PrivateOfferCard } from "./PrivateOfferCard";

/**
 * fix-qa-1212 Owner 2: a private offer opened from its notification (`/offers/{id}`), for its recipient only. Same
 * card as Saved offers' "Just for you"; the back link goes there, where the answered offer then shows as a claim.
 */
export function PrivateOfferPage({ page }: { page: OwnPrivateOfferPage }): React.JSX.Element {
  return (
    <div
      data-page="private-offer"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-4 pb-8 lg:pt-8"
    >
      <TransitionLink
        href="/offers/saved"
        direction="back"
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Saved offers
      </TransitionLink>
      <PrivateOfferCard
        offer={page.offer}
        step={page.step}
        memberId={page.memberId}
        headingLevel={1}
      />
    </div>
  );
}
