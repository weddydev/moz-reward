"use client";

import Link from "next/link";
import { type ComponentProps, lazy, Suspense, useEffect, useState } from "react";
import { buttonClasses } from "@/components/ui/button-classes";
import { preloadQuietly } from "@/lib/preload";
import { landingJoinPath } from "@/lib/referral-invite";
import { useHydrated } from "@/lib/use-hydrated";

/**
 * The sheet's code (form, overlays, profile fields) is fetched the first time it is wanted (C-64). `React.lazy`
 * rendered only once hydrated (never on the server), not `next/dynamic`, whose own runtime cost the landing and
 * shop pages ~2.5 KB gzip of initial JS (P3-14).
 */
const loadSheet = () => import("./JoinSheet");
const JoinSheet = lazy(() => loadSheet().then((m) => ({ default: m.JoinSheet })));

type SheetProps = Omit<ComponentProps<typeof JoinSheet>, "open" | "onOpenChange">;

/**
 * "Collect points" for a signed-in visitor who isn't a member (PRODUCT §3, P1-04, C-52; P1-08 C-64): the CTA
 * ships with the landing page; the join sheet loads on demand, when the visitor taps it or arrives with
 * `?join=1` (back from sign-in). Before hydration the CTA is a link to `?join=1`, which opens the sheet once
 * the page is interactive. Hover, focus or a touch on the CTA starts the download early, so the sheet is
 * usually there by the time the tap lands. Once loaded, the sheet stays mounted: what was typed survives
 * closing and reopening it.
 */
export function JoinCta({
  autoOpen,
  ...sheet
}: SheetProps & { autoOpen: boolean }): React.JSX.Element {
  const hydrated = useHydrated();
  const [wanted, setWanted] = useState(autoOpen);
  const [open, setOpen] = useState(autoOpen);

  // `?join=1` (back from sign-in, or a tap before hydration) has done its job once the sheet is asked for.
  useEffect(() => {
    if (!autoOpen) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("join")) return;
    url.searchParams.delete("join");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
  }, [autoOpen]);

  const warm = (): void => {
    preloadQuietly(loadSheet);
  };
  return (
    <>
      <Link
        href={landingJoinPath(sheet.shopCode, sheet.referralCode ?? null)}
        className={buttonClasses({ size: 54, block: true })}
        data-testid="landing-collect"
        onPointerEnter={warm}
        onFocus={warm}
        onTouchStart={warm}
        onClick={(e) => {
          // Not `if (!hydrated)`: this runs only once React has the link. A tap in the render before `hydrated` turns true
          // then followed the link in place to `?join=1`, which a page already on screen doesn't read: no sheet (P5-09).
          e.preventDefault();
          setWanted(true);
          setOpen(true);
        }}
      >
        Collect points
      </Link>
      {wanted && hydrated ? (
        <Suspense fallback={null}>
          <JoinSheet {...sheet} open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
