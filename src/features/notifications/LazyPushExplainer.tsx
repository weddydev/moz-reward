"use client";

import { type ComponentType, useEffect, useState } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { OFFERS_ACCEPTED_EVENT } from "@/lib/push-support";

type Props = { hasPoints: boolean; saidYes?: boolean };

/**
 * The Wallet's push explainer, its code fetched after hydration (P3-14, Lighthouse: the push code was in the
 * Wallet's initial JS). Same first paint: the explainer itself renders nothing until hydrated (it reads
 * localStorage). A plain `import()` in an effect, not `next/dynamic`, whose own runtime costs ~2.5 KB gzip.
 * With no points its code isn't fetched until the member says yes to a shop's offers (`OFFERS_ACCEPTED_EVENT`): then
 * it offers notifications right there, on the shop page, Offers and the Wallet alike.
 */
export function LazyPushExplainer({
  hasPoints = false,
}: {
  hasPoints?: boolean;
}): React.JSX.Element | null {
  const [Explainer, setExplainer] = useState<ComponentType<Props> | null>(null);
  const [saidYes, setSaidYes] = useState(false);
  useEffect(() => {
    const yes = (): void => {
      setSaidYes(true);
    };
    window.addEventListener(OFFERS_ACCEPTED_EVENT, yes);
    return () => {
      window.removeEventListener(OFFERS_ACCEPTED_EVENT, yes);
    };
  }, []);
  const wanted = hasPoints || saidYes;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    // A failed chunk fetch (offline) leaves the card out until the next load; push stays in Settings. Anything
    // else is reported.
    import("./PushExplainer")
      .then((m) => {
        if (live) setExplainer(() => m.PushExplainer);
      })
      .catch(reportUnlessChunkLoad);
    return () => {
      live = false;
    };
  }, [wanted]);
  return Explainer ? <Explainer hasPoints={hasPoints} saidYes={saidYes} /> : null;
}
