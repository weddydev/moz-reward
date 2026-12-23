"use client";

import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import type { WalletOffersPrompt } from "./WalletOffersPrompt";

type Props = ComponentProps<typeof WalletOffersPrompt>;

/**
 * The Wallet's "Get offers" card, its code fetched after hydration and only when there is a shop to ask about, as the
 * push explainer's below it (`LazyPushExplainer`: the Wallet's initial JS budget). The card shows only then anyway.
 */
export function LazyWalletOffersPrompt({ shop }: Props): React.JSX.Element | null {
  const [Prompt, setPrompt] = useState<ComponentType<Props> | null>(null);
  const wanted = shop !== null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    import("./WalletOffersPrompt")
      .then((m) => {
        if (live) setPrompt(() => m.WalletOffersPrompt);
      })
      .catch(reportUnlessChunkLoad);
    return () => {
      live = false;
    };
  }, [wanted]);
  return Prompt ? <Prompt shop={shop} /> : null;
}
