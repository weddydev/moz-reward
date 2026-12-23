"use client";

import { Bell, LogIn, ScanLine } from "lucide-react";
import { usePathname } from "next/navigation";
import { TransitionLink } from "@/components/motion";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import { InstallChip } from "@/features/install/InstallChip";
import { useInstall } from "@/features/install/store";
import { cx } from "@/lib/cx";
import { bellLabel, unreadBadge } from "@/lib/notification-inbox";
import { PortalSwitcher } from "./PortalSwitcher";
import { Wordmark } from "./Wordmark";
import type { ShellProps } from "./types";

const iconLink =
  "pressable text-ink hover:bg-surface-2 inline-grid size-11 place-items-center rounded-md";

/**
 * The bar above the page content (DESIGN §5). Pages render their own title (h1); the header carries the
 * brand and actions. Customer, below 768px: notifications (or Sign in for visitors), the install chip
 * (P5-03; while it shows, narrow phones get the crown alone) and the role switcher (on the Wallet the page's own header carries the bell, as the reference's
 * `.w-head`; both count what's new, so a notice that arrives on any page shows); from 768px the rail has all of it, so there is no header. Shop and admin,
 * below 1024px: the brand and the active shop; from 1024px the shop gets the primary action (Scan member QR:
 * desktop has no Scan nav item). Search arrives with the search features (DECISIONS 13 Nov 2026).
 */
export function PortalHeader({ chrome }: { chrome: ShellProps }): React.JSX.Element | null {
  const pathname = usePathname();
  const { chip } = useInstall();
  if (chrome.portal === "customer") {
    const unread = chrome.counts["/notifications"] ?? 0;
    const badge = unreadBadge(unread);
    // Sign in, or the role switcher, beside the chip needs the wordmark's room on every phone up to 429px.
    const full = !chrome.signedIn || chrome.portals.length > 1;
    return (
      <header className="pt-safe pl-safe pr-safe md:hidden">
        <div className="mx-auto flex h-14 max-w-(--content-max) items-center justify-between gap-2 px-4">
          <TransitionLink href="/wallet" className="inline-flex min-h-11 items-center rounded-md">
            <Wordmark
              labelClassName={chip ? (full ? "max-[429px]:sr-only" : "max-[359px]:sr-only") : ""}
            />
          </TransitionLink>
          <div className="flex items-center gap-1">
            <InstallChip place="header" />
            {chrome.signedIn ? (
              <>
                {pathname === "/wallet" ? null : (
                  <TransitionLink
                    href="/notifications"
                    aria-label={bellLabel(unread)}
                    aria-current={pathname.startsWith("/notifications") ? "page" : undefined}
                    className={cx(iconLink, "relative")}
                  >
                    <Icon icon={Bell} />
                    {badge ? (
                      <i
                        className="m-nav-count absolute top-0.5 left-6"
                        aria-hidden="true"
                        data-testid="header-bell-badge"
                      >
                        {badge}
                      </i>
                    ) : null}
                  </TransitionLink>
                )}
                <PortalSwitcher portals={chrome.portals} current="customer" compact />
              </>
            ) : (
              // The small size fits the 56 px header; one line, never squeezed (it wrapped at 320, P3-B close review).
              <a
                href="/sign-in"
                className={buttonClasses({
                  variant: "orbit",
                  size: 46,
                  className: "m-btn-tight shrink-0 whitespace-nowrap",
                })}
              >
                <Icon icon={LogIn} size={18} />
                Sign in
              </a>
            )}
          </div>
        </div>
      </header>
    );
  }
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
