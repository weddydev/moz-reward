"use client";

import { useState } from "react";
import { OFFERS_ASK_KEY } from "@/lib/push-support";
import { useHydrated } from "@/lib/use-hydrated";
import { OffersPrompt } from "./OffersPrompt";

const readDismissed = (): boolean => {
  try {
    return window.localStorage.getItem(OFFERS_ASK_KEY) === "dismissed";
  } catch {
    return false;
  }
};

/**
 * The Wallet's one "Get offers" card (demo fix, 23 Dec): the first shop the member hasn't answered. One at most, and no
 * second one straight after a yes or a "Not now"; "Not now" is remembered on this device, like the push explainer's.
 * Below the shops and shown once hydrated (the choice is in localStorage), so it moves nothing above it.
 */
export function WalletOffersPrompt({
  shop,
}: {
  shop: {
    shopId: string;
    name: string;
    consent: { version: string; question: string; details: string };
  } | null;
}): React.JSX.Element | null {
  const hydrated = useHydrated();
  // The shop asked about on this visit: a refresh after the yes hands down the next one, which waits for another visit.
  const [asked] = useState(shop);
  const [dismissed, setDismissed] = useState(false);
  if (!asked || !hydrated || dismissed || readDismissed()) return null;
  return (
    <div className="empty:hidden lg:max-w-md">
      <OffersPrompt
        shopId={asked.shopId}
        shopName={asked.name}
        consent={asked.consent}
        testId="wallet-offers-prompt"
        onNotNow={() => {
          try {
            window.localStorage.setItem(OFFERS_ASK_KEY, "dismissed");
          } catch {
            // Private mode: hidden for this visit only.
          }
          setDismissed(true);
          document.getElementById("main")?.focus({ preventScroll: true });
        }}
      />
    </div>
  );
}
