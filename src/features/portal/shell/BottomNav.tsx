"use client";

import { usePathname } from "next/navigation";
import { useState } from "react";
import { TransitionLink } from "@/components/motion";
import { Dock, DOCK_ITEM, DOCK_SCAN, scanPress } from "@/components/ui/Dock";
import { DOCK_ICONS } from "@/components/ui/dock-icons";
import { Icon } from "@/components/ui/Icon";
import { dockPlacement, plainClick } from "./dock-placement";
import { NAV_LABEL } from "./labels";
import { NavCount } from "./NavCount";
import { useDockPending } from "./use-dock-pending";
import type { PortalRoute } from "../routes";
import type { ShellProps } from "./types";
import type { LucideIcon } from "lucide-react";

type IconOf = (name: string) => LucideIcon;

/** The dock's last place and its sheet, for a portal with more pages than the dock holds (`StaffDock`). */
export type DockMore = {
  /** The item in the dock. */
  Item: React.ComponentType<{ count: number; active: boolean; open: boolean; onOpen: () => void }>;
  Sheet: React.ComponentType<{
    rest: readonly PortalRoute[];
    active: string | null;
    chrome: ShellProps;
    open: boolean;
    onClose: () => void;
  }>;
};

/** A dock icon: the reference's own drawing where it has one (customer items), else the Lucide icon. */
function DockGlyph({ name, iconOf }: { name: string; iconOf: IconOf }): React.JSX.Element {
  const Molten = DOCK_ICONS[name];
  return Molten ? <Molten /> : <Icon icon={iconOf(name)} />;
}

/**
 * The mobile bottom nav (DESIGN §5, PD-07): the floating dock. Customer Wallet, Offers, raised Scan, Market, Me
 * (below 768px); shop Home, Requests, Scan, Customers, More and admin Overview, Applications, Shops, Moderation,
 * More (below 1024px). The current page sits on the dock's liquid gold, which pours to the next one as the
 * route changes; Scan is the raised coin (its name is read out, not shown). `position: fixed` and safe-area
 * aware, so the shell keeps it outside `RouteTransition`. "More" opens a sheet with the rest of the role's
 * pages, the shop switcher and the role switcher.
 *
 * Labels never truncate: at 320px a column is 56px and "Customers" needs about that much, so a label may spill a
 * few pixels into its neighbour's space, centred (its neighbour is the label-less Scan coin or "More"); the dock
 * never scrolls sideways (E2E at 320px).
 *
 * Rendered by `CustomerDock` and `StaffDock`: the staff's icons and "More" stay out of the customer pages' JS.
 */
export function BottomNav({
  items,
  chrome,
  active,
  iconOf,
  more,
}: {
  items: readonly PortalRoute[];
  chrome: ShellProps;
  /** The path of the nav item the current page belongs to; null when none does. */
  active: string | null;
  /** The Lucide icon of a route the dock draws no icon for. */
  iconOf: IconOf;
  more?: DockMore;
}): React.JSX.Element {
  const pathname = usePathname();
  // Open for the page it was opened on: a navigation underneath (Back, a link) closes it.
  const [moreOpenOn, setMoreOpenOn] = useState<string | null>(null);
  const moreOpen = moreOpenOn === pathname;
  const setMoreOpen = (open: boolean): void => {
    setMoreOpenOn(open ? pathname : null);
  };
  const bar = items.filter((r) => r.mobile);
  const rest = items.filter((r) => !r.mobile);
  const hasMore = more !== undefined;
  const moreCount = rest.reduce((n, r) => n + (chrome.counts[r.path] ?? 0), 0);
  const moreActive = rest.some((r) => r.path === active);
  // A tap pours the gold at once; the committed route takes over when the URL changes (dockPlacement), and the
  // tap is dropped then, so Back to the tapping page settles the gold on it (useDockPending).
  const [pending, tap] = useDockPending(pathname);
  const { current, columns, column, liquid } = dockPlacement({
    bar,
    rest,
    activePath: active,
    hasMore,
    pathname,
    pending,
  });
  const tapped = (e: React.MouseEvent, col: number): void => {
    if (plainClick(e)) tap(col);
  };
  return (
    <>
      <Dock
        label={NAV_LABEL[chrome.portal]}
        active={liquid}
        column={column}
        columns={columns}
        hideFrom={chrome.portal === "customer" ? "md" : "lg"}
        data-portal-nav="bottom"
        data-until={chrome.portal === "customer" ? "md" : "lg"}
      >
        {bar.map((r, i) => {
          const isActive = r.path === active;
          const label = r.mobileLabel ?? r.label;
          const tab = current >= 0 ? { tab: { from: current, to: i } } : {};
          return r.raised ? (
            <TransitionLink
              key={r.path}
              href={chrome.targets?.[r.path] ?? r.path}
              {...tab}
              aria-current={isActive ? "page" : undefined}
              data-raised
              className={DOCK_SCAN}
              onClick={(e) => {
                scanPress(e.currentTarget);
                tapped(e, -1);
              }}
            >
              <DockGlyph name={r.icon} iconOf={iconOf} />
              <span className="sr-only">{label}</span>
            </TransitionLink>
          ) : (
            <TransitionLink
              key={r.path}
              href={chrome.targets?.[r.path] ?? r.path}
              {...tab}
              aria-current={isActive ? "page" : undefined}
              data-liq
              className={DOCK_ITEM}
              onClick={(e) => {
                tapped(e, i);
              }}
            >
              <DockGlyph name={r.icon} iconOf={iconOf} />
              <span data-nav-label>{label}</span>
              <NavCount n={chrome.counts[r.path]} path={r.path} />
            </TransitionLink>
          );
        })}
        {more ? (
          <more.Item
            count={moreCount}
            active={moreActive}
            open={moreOpen}
            onOpen={() => {
              setMoreOpen(true);
            }}
          />
        ) : null}
      </Dock>
      {more ? (
        <more.Sheet
          rest={rest}
          active={active}
          chrome={chrome}
          open={moreOpen}
          onClose={() => {
            setMoreOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
