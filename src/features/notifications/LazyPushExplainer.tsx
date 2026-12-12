"use client";

import { type ComponentType, useEffect, useState } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";

type Props = { hasPoints: boolean };

/**
 * The Wallet's push explainer, its code fetched after hydration (P3-14, Lighthouse: the push code was in the
 * Wallet's initial JS). Same first paint: the explainer itself renders nothing until hydrated (it reads
 * localStorage). A plain `import()` in an effect, not `next/dynamic`, whose own runtime costs ~2.5 KB gzip.
 */
export function LazyPushExplainer(props: Props): React.JSX.Element | null {
  const [Explainer, setExplainer] = useState<ComponentType<Props> | null>(null);
  useEffect(() => {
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
  }, []);
  return Explainer ? <Explainer {...props} /> : null;
}
