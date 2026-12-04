import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { endLabel } from "@/features/offers/when";
import { FeedCard } from "@/features/offers-feed/FeedCard";
import { SavedOffers } from "@/features/offers-feed/Saved";
import { formatDate } from "@/lib/format-date";
import type { MyOffers } from "@/server/services/own-offers";
import { ClaimFlow } from "./ClaimFlow";

type Claim = MyOffers["claims"][number];

function claimLine(c: Claim): string {
  switch (c.state) {
    case "used":
      return c.confirmedAt ? `Used ${formatDate(c.confirmedAt)}` : "Used";
    case "expired":
      return "Expired";
    case "gone":
      return "This offer is no longer available.";
    case "left":
      return `Rejoin ${c.shopName} to use it.`;
    case "ready":
      return c.offer?.endsAt ? `Valid until ${endLabel(c.offer.endsAt)}` : "";
  }
}

/** Private offers to answer, claims and saved offers (P3-06, PRODUCT §8). */
export function MyOffersPage({ offers, now }: { offers: MyOffers; now: Date }): React.JSX.Element {
  const { memberId, saved, claims, privateOffers } = offers;
  const at = now.toISOString();
  return (
    <div
      data-page="saved-offers"
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-4 pb-8 lg:max-w-[1120px] lg:px-8 lg:pt-8"
    >
      <TransitionLink
        href="/offers"
        direction="back"
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Offers
      </TransitionLink>
      <h1 className="text-h1">Saved offers</h1>

      {privateOffers.length > 0 ? (
        <section className="flex flex-col gap-3" data-testid="private-offers">
          <h2 className="text-h2">Just for you</h2>
          <ul className="grid gap-3 lg:grid-cols-2">
            {privateOffers.map((o) => (
              <li key={o.offerId} data-testid="private-offer">
                <Card className="flex h-full flex-col gap-3 p-5">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-h3 [overflow-wrap:anywhere]">{o.title}</h3>
                    <p className="text-small text-ink-2 break-words">
                      {o.shopName} · until {endLabel(o.endsAt)}
                    </p>
                  </div>
                  <p className="text-body break-words whitespace-pre-line">{o.description}</p>
                  {o.terms ? (
                    <p className="text-small text-ink-2 break-words whitespace-pre-line">
                      {o.terms}
                    </p>
                  ) : null}
                  <div className="mt-auto">
                    <ClaimFlow
                      offerId={o.offerId}
                      step={{ kind: "claim" }}
                      memberId={memberId}
                      shopName={o.shopName}
                      privateOffer
                    />
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {claims.length > 0 ? (
        <section className="flex flex-col gap-3" data-testid="claims">
          <h2 className="text-h2">Claimed</h2>
          <ul className="grid gap-3 lg:grid-cols-2">
            {claims.map((c) => (
              <li key={c.id} data-testid="claim" data-state={c.state}>
                <Card className="flex h-full flex-col gap-3 p-5">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-h3 [overflow-wrap:anywhere]">
                      {c.offer?.title ?? `An offer from ${c.shopName}`}
                    </h3>
                    <p className="text-small text-ink-2 break-words">
                      {c.offer ? `${c.shopName} · ${claimLine(c)}` : claimLine(c)}
                    </p>
                  </div>
                  {c.state === "ready" ? (
                    <div className="mt-auto">
                      <ClaimFlow
                        offerId={c.offerId}
                        step={{ kind: "show", claimId: c.id }}
                        memberId={memberId}
                        shopName={c.shopName}
                      />
                    </div>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-3" data-testid="saved">
        <h2 className="text-h2">Saved</h2>
        {saved.length > 0 ? (
          <SavedOffers signedIn initial={saved.map((o) => o.id)}>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {saved.map((o) => (
                <li key={o.id}>
                  <FeedCard offer={o} now={at} />
                </li>
              ))}
            </ul>
          </SavedOffers>
        ) : (
          <Card>
            <EmptyState
              title="No saved offers"
              message="Tap the heart on an offer to keep it here. We'll remind you before it ends if you accept offers from that shop."
              action={
                <TransitionLink href="/offers" className={buttonClasses({ size: 46 })}>
                  See offers
                </TransitionLink>
              }
            />
          </Card>
        )}
      </section>
    </div>
  );
}
