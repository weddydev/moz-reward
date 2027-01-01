"use client";

import Link from "next/link";
import { useNoPrefetch } from "@/components/ui/read-only";
import { type Hero, setHero } from "@/lib/motion/hero-handoff";
import { setNavIntent } from "@/lib/motion/nav-intent";
import { NAV, type NavType, tabTransitionTypes } from "@/lib/motion/route-transitions";
import { wipePlayer } from "@/lib/motion/wipe-player";
import { rememberOpenedCard } from "@/lib/opened-card";
import { ownDocumentClick } from "./own-document";

type LinkProps = React.ComponentProps<typeof Link>;

/**
 * A `next/link` that tells the arriving page which way to slide in: `forward` (deeper: from the right),
 * `back` (up/out: from the left), or a tab move (`tab: { from, to }` positions in the nav order). Without a
 * direction it is a plain Link (the page only fades in). Only a plain left click records it: a modified
 * click opens a new tab and must not tag a later navigation. `hero` hands the card's identity (id, name, image:
 * what the card already shows) to the destination's loading state, so a card → page morph still forms when the
 * page commits its loading fallback first (`hero-handoff`). `wipe` plays the gold wipe (PD-08, `wipe-stage.ts`):
 * "open" on a Wallet card (the shop opens in a metal circle from the tap), "back" on the shop's back link.
 * A page with a map loads as its own document (`own-document.ts`: the CSP is per document).
 * Inside a `NoPrefetchScope` (an admin's view as shop) it never prefetches.
 */
export function TransitionLink({
  direction,
  tab,
  hero,
  wipe,
  onClick,
  ...props
}: LinkProps & {
  direction?: "forward" | "back";
  tab?: { from: number; to: number };
  hero?: Hero;
  wipe?: "open" | "back";
}): React.JSX.Element {
  // An admin's view as shop prefetches nothing: each page view is audited [17].
  const noPrefetch = useNoPrefetch();
  const type: NavType | undefined = tab
    ? tabTransitionTypes(tab.from, tab.to)[0]
    : direction
      ? direction === "forward"
        ? NAV.forward
        : NAV.back
      : undefined;
  return (
    <Link
      {...props}
      {...(noPrefetch ? { prefetch: false } : {})}
      onClick={(e) => {
        onClick?.(e);
        const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
        if (!plain || e.defaultPrevented || ownDocumentClick(e)) return;
        if (type) setNavIntent(e.currentTarget.href, type);
        if (hero) setHero(e.currentTarget.href, hero);
        if (wipe === "open") {
          rememberOpenedCard(e.currentTarget.href);
          wipePlayer()?.startWipe(e.currentTarget.href, e, e.currentTarget);
        }
        if (wipe === "back") wipePlayer()?.wipeBack(e.currentTarget.href, e, e.currentTarget);
      }}
    />
  );
}
