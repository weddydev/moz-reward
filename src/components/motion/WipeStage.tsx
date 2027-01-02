"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { lazyModule } from "@/lib/lazy-module";

const loadStage = lazyModule(() => import("@/lib/motion/wipe-stage"));
/** Where a link plays the wipe (`wipe=` on a `TransitionLink`): a Wallet card, and a shop page's way back. */
const wipes = (pathname: string): boolean =>
  pathname === "/wallet" || pathname.startsWith("/shops/");

/**
 * The fixed layer the card → shop gold wipe plays on (PD-08; `wipe-stage.ts`): the metal circle on the way in,
 * the closing copy of the shop on the way back. Hidden at rest; under the dock and the rail, over the page
 * content; never takes a tap. Mounted once in the customer shell, outside the page content (which moves).
 * The wipe's code is fetched on the pages with a link that plays it (P5-14); a tap before it is there, or without it,
 * gives the normal slide.
 */
export function WipeStage(): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const wanted = wipes(usePathname());
  const unregister = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!wanted || unregister.current) return;
    let live = true;
    loadStage()
      .then(({ registerWipeStage }) => {
        if (!live) return;
        registerWipeStage(ref.current);
        ref.current?.setAttribute("data-ready", ""); // for the E2E specs: from here on a tap plays the wipe
        unregister.current = () => {
          registerWipeStage(null);
        };
      })
      .catch(reportUnlessChunkLoad);
    return () => {
      live = false;
    };
  }, [wanted]);
  // The stage stays registered on the next pages: a wipe can still be playing when its page has gone.
  useEffect(
    () => () => {
      unregister.current?.();
      unregister.current = null;
    },
    [],
  );
  return (
    <div ref={ref} className="m-wipe-stage" hidden aria-hidden="true" data-testid="wipe-stage">
      <div className="m-wipe" />
    </div>
  );
}
