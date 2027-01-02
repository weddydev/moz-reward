"use client";

import { ScanLine } from "lucide-react";
import { usePathname } from "next/navigation";
import { TransitionLink } from "@/components/motion";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import { cx } from "@/lib/cx";
import { Wordmark } from "./Wordmark";
import type { ShellProps } from "./types";

/**
 * The shop and admin portals' bar above the page content (DESIGN §5). Below 1024px: the brand and the active shop; from
 * 1024px the shop gets the primary action (Scan member QR: desktop has no Scan nav item). Its own file, so the customer
 * header's install store and chip stay out of every shop page's initial JS (follow-up 507).
 */
export function StaffHeader({ chrome }: { chrome: ShellProps }): React.JSX.Element {
  const pathname = usePathname();
  const shop = chrome.shops.find((s) => s.id === chrome.activeShopId) ?? null;
  return (
    <header
      className={cx(
        "pt-safe pl-safe pr-safe",
        // Desktop: no row of its own, so page titles start at the same height in every portal; the shop's
        // primary action sits over the right of the title row (reference: dashboard).
        chrome.portal === "admin" ? "lg:hidden" : "lg:absolute lg:top-6 lg:right-8 lg:z-10",
      )}
    >
      <div className="flex min-h-14 items-center justify-between gap-3 px-4 lg:min-h-0 lg:px-0">
        <div className="flex min-w-0 items-center gap-2 lg:hidden">
          {/* Below 360px the crown alone, so the shop's name has room. */}
          <Wordmark labelClassName="max-[359px]:sr-only" />
          {shop ? (
            <span className="text-small text-ink-2 truncate font-semibold" data-active-shop>
              {shop.name}
            </span>
          ) : chrome.portal === "admin" ? (
            <span className="text-small text-ink-2 font-semibold">Admin</span>
          ) : null}
        </div>
        {/* Not on the scan page itself: the pill would point at the page you're on (FOLLOWUPS, P2-02 close). Not in
            an admin's read-only view either (P2-12): scanning awards, and the banner holds the top of the page. */}
        {chrome.portal === "shop" && pathname !== "/dashboard/scan" && !chrome.viewAs ? (
          <div className="hidden lg:block">
            <TransitionLink href="/dashboard/scan" className={buttonClasses({ size: 54 })}>
              <Icon icon={ScanLine} />
              Scan member QR
            </TransitionLink>
          </div>
        ) : null}
      </div>
    </header>
  );
}
