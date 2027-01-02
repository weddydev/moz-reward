import { RouteTransition } from "@/components/motion";
import { NoPrefetchScope } from "@/components/ui/read-only";
import { Toaster } from "@/components/ui/Toast";
import { UpdateHost } from "@/features/pwa/UpdateHost";
import { cx } from "@/lib/cx";
import { VIEW_AS_REASON_ID } from "./shell/view-as-reason";
import type { ShellProps } from "./shell/types";

/**
 * The frame every portal page sits in (P0-12, DESIGN §5): the side navigation (customer rail from 768px,
 * shop/admin sidebar from 1024px), the header, the page content, the bottom nav below those widths and the
 * toast region. Rendered by the group layout only **after** its gate allowed the request, so a portal-level
 * deny shows no shell.
 *
 * Only the page content is inside `RouteTransition`. The bottom nav, the rail and the Toaster are
 * `position: fixed` and stay outside it: sliding content has a transform, which would make it their
 * containing block. `<main id="main">` is here (the skip link's target), so portal pages render no `<main>`.
 *
 * An admin's view as shop (P2-12) is read-only: no link in the shell prefetches (`NoPrefetchScope`), and every
 * control in the page is off through a disabled `<fieldset>` described by the banner's reason. The banner's Exit and
 * the menus' sign-out sit outside it and still work.
 *
 * Used through `CustomerShell` and `StaffShell`, which pass each portal's own parts as slots: a part imported here is
 * in the initial JS of all three portals, shown or not.
 */
export function PortalShell({
  chrome,
  side,
  banner,
  header,
  overlay,
  dock,
  extras,
  children,
}: {
  chrome: ShellProps;
  /** The side navigation: the customer rail, or the shop and admin sidebar. */
  side: React.ReactNode;
  /** Above the header. */
  banner?: React.ReactNode;
  /** The bar above the page content: `CustomerHeader` or `StaffHeader`. */
  header: React.ReactNode;
  /** Over the content, under the dock and the rail. */
  overlay?: React.ReactNode;
  dock: React.ReactNode;
  /** What shows nothing by itself, or only as an overlay. */
  extras?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  const customer = chrome.portal === "customer";
  const viewing = chrome.viewAs !== undefined;
  const shell = (
    <div
      data-portal={chrome.portal}
      className={cx("flex min-h-0 flex-1 flex-col", customer ? "md:flex-row" : "lg:flex-row")}
    >
      {side}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {banner}
        {header}
        {/* Bottom padding below the dock's breakpoint: its gap, height and Scan coin (`--dock-top`), so nothing hides under it. */}
        <main
          id="main"
          className={cx(
            "min-w-0 flex-1 pb-[calc(var(--dock-top)+16px)]",
            customer ? "md:pb-0" : "lg:pb-0",
          )}
        >
          <RouteTransition>
            {viewing ? (
              // Every control in the viewed page is off (the P2-10 plan lock's pattern; no layout change).
              <fieldset
                disabled
                data-view-as-locked=""
                aria-describedby={VIEW_AS_REASON_ID}
                className="contents"
              >
                {children}
              </fieldset>
            ) : (
              children
            )}
          </RouteTransition>
        </main>
      </div>
      {overlay}
      {dock}
      {extras}
      <UpdateHost />
      <Toaster />
    </div>
  );
  return viewing ? <NoPrefetchScope>{shell}</NoPrefetchScope> : shell;
}
