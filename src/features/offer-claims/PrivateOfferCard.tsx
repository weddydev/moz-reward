import { Card } from "@/components/ui/Card";
import { endLabel } from "@/features/offers/when";
import type { ClaimStep } from "@/lib/offers/claims";
import type { OwnPrivateOffer } from "@/server/repos/own-offers";
import { ClaimFlow } from "./ClaimFlow";

/**
 * One private offer for its recipient (P3-06): title, shop and end, the text and terms, then Accept / Skip (or, once
 * accepted, its claim's step). Saved offers' "Just for you" list and the offer's own page (fix-qa-1212 Owner 2).
 */
export function PrivateOfferCard({
  offer: o,
  step,
  memberId,
  headingLevel = 3,
}: {
  offer: OwnPrivateOffer;
  step: ClaimStep;
  memberId: string | null;
  headingLevel?: 1 | 3;
}): React.JSX.Element {
  const Heading = headingLevel === 1 ? "h1" : "h3";
  return (
    <Card className="flex h-full flex-col gap-3 p-5" data-testid="private-offer">
      <div className="flex flex-col gap-1">
        <Heading
          className={`${headingLevel === 1 ? "text-h1" : "text-h3"} [overflow-wrap:anywhere]`}
        >
          {o.title}
        </Heading>
        <p className="text-small text-ink-2 break-words">
          {o.shopName} · until {endLabel(o.endsAt, o.country)}
        </p>
      </div>
      <p className="text-body break-words whitespace-pre-line">{o.description}</p>
      {o.terms ? (
        <p className="text-small text-ink-2 break-words whitespace-pre-line">{o.terms}</p>
      ) : null}
      <div className="mt-auto">
        <ClaimFlow
          offerId={o.offerId}
          step={step}
          memberId={memberId}
          shopName={o.shopName}
          country={o.country}
          privateOffer={step.kind === "claim"}
        />
      </div>
    </Card>
  );
}
