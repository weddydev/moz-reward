"use client";

import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import { NoPrefetchScope } from "@/components/ui/read-only";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { areaLine } from "@/features/landing/view";
import { FeedCard } from "@/features/offers-feed/FeedCard";
import { OfferBody, type OfferBodyData } from "@/features/offers-feed/OfferBody";
import { SavedOffers } from "@/features/offers-feed/Saved";

type View = "card" | "detail";

const NONE: readonly string[] = [];
/** The phone's screen: 390 px wide, drawn at two thirds. */
const SCREEN = { width: 390, height: 810, transform: "scale(0.6667)" } as const;

/**
 * The builder's live phone preview (P3-04 plan §4–5, screen 17 "Live preview"): the feed's own card and the offer
 * page's own body, drawn small, so it always matches what customers get. Nothing in it can be pressed but the switch.
 */
export function OfferPreview({
  offer,
  category,
  now,
}: {
  offer: OfferBodyData;
  category: string;
  now: string;
}): React.JSX.Element {
  const [view, setView] = useState<View>("detail");
  return (
    <div className="flex flex-col items-center gap-4" data-testid="offer-preview">
      <SegmentedControl
        label="Preview as"
        options={[
          { value: "card", label: "Card" },
          { value: "detail", label: "Detail" },
        ]}
        value={view}
        onChange={setView}
      />
      <div
        className="border-ink w-[280px] rounded-[40px] border-[10px]"
        aria-label={view === "card" ? "Preview: offer card" : "Preview: offer page"}
        role="img"
      >
        <div className="bg-surface h-[540px] w-[260px] overflow-hidden rounded-[30px]" inert>
          <NoPrefetchScope>
            <SavedOffers signedIn initial={NONE}>
              <div className="flex origin-top-left flex-col gap-5 px-4 pt-8" style={SCREEN}>
                {view === "card" ? (
                  <>
                    <span className="font-display text-h1">Offers</span>
                    <div>
                      <FeedCard offer={offer} now={now} />
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-small text-ink-2 inline-flex items-center gap-1 font-semibold">
                      <Icon icon={ChevronLeft} size={18} /> Offers
                    </span>
                    <OfferBody
                      phone
                      offer={offer}
                      now={now}
                      shopLine={areaLine(category, offer.town)}
                      claim={<span className={buttonClasses({ block: true })}>Claim offer</span>}
                    />
                  </>
                )}
              </div>
            </SavedOffers>
          </NoPrefetchScope>
        </div>
      </div>
    </div>
  );
}
