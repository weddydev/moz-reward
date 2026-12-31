"use client";

import { type ComponentProps, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { offersAskKey } from "@/lib/push-support";
import { useHydrated } from "@/lib/use-hydrated";
import { OffersPrompt } from "./OffersPrompt";

const readFolded = (key: string): boolean => {
  try {
    return window.localStorage.getItem(key) === "dismissed";
  } catch {
    return false;
  }
};

/**
 * The shop page's "Get offers" card with "Not now" (demo fix, 23 Dec): the card sits above the vault, so a member who
 * isn't interested folds it to one quiet line, remembered for this shop on this device. The line opens the question
 * again; it never says yes by itself (the tap that does is the card's, under the full wording).
 * Straight after joining (`justJoined`) nothing shows until the page is opened again: the join sheet has just asked, and
 * `?welcome=1` leaves the address while the page is open (W6).
 */
export function ShopOffersPrompt({
  shopId,
  shopName,
  consent,
  justJoined = false,
}: Pick<ComponentProps<typeof OffersPrompt>, "shopId" | "shopName" | "consent"> & {
  justJoined?: boolean;
}): React.JSX.Element | null {
  const key = offersAskKey(shopId);
  const hydrated = useHydrated();
  const [chosen, setChosen] = useState<"open" | "folded" | null>(null);
  const [held, setHeld] = useState(justJoined);
  if (justJoined && !held) setHeld(true);
  const folded = chosen === "folded" || (chosen === null && hydrated && readFolded(key));
  const box = useRef<HTMLDivElement>(null);
  // The button just pressed is gone: the one that took its place gets the focus.
  useEffect(() => {
    if (chosen) box.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [chosen]);
  if (held) return null;
  return (
    <div ref={box} className="empty:hidden">
      {folded ? (
        <Button
          variant="ghost"
          size={46}
          celebrate={false}
          onClick={() => {
            setChosen("open");
          }}
          data-testid="shop-offers-prompt-open"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">Get offers from {shopName}?</span>
        </Button>
      ) : (
        <OffersPrompt
          shopId={shopId}
          shopName={shopName}
          consent={consent}
          testId="shop-offers-prompt"
          onNotNow={() => {
            try {
              window.localStorage.setItem(key, "dismissed");
            } catch {
              // Private mode: folded for this visit only.
            }
            setChosen("folded");
          }}
        />
      )}
    </div>
  );
}
