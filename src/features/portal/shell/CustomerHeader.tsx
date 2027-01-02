"use client";

import { Bell, LogIn } from "lucide-react";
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
 * The customer portal's bar above the page content (DESIGN §5), below 768px: notifications (or Sign in for visitors),
 * the install chip (P5-03; while it shows, narrow phones get the crown alone) and the role switcher (on the Wallet the
 * page's own header carries the bell, as the reference's `.w-head`; both count what's new, so a notice that arrives on
 * any page shows). From 768px the rail has all of it, so there is no header. Pages render their own title (h1); the
 * header carries the brand and actions. Search arrives with the search features (DECISIONS 13 Nov 2026).
 */
export function CustomerHeader({ chrome }: { chrome: ShellProps }): React.JSX.Element {
  const pathname = usePathname();
  const { chip } = useInstall();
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
