"use client";

import { Ellipsis } from "lucide-react";
import { usePathname } from "next/navigation";
import { TransitionLink } from "@/components/motion";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { DOCK_ITEM } from "@/components/ui/Dock";
import { Icon } from "@/components/ui/Icon";
import { SignOutButton } from "@/features/auth/SignOutButton";
import { cx } from "@/lib/cx";
import { useHydrated } from "@/lib/use-hydrated";
import { activeItem } from "../active-item";
import { navIcon } from "../nav-icons";
import { BottomNav, type DockMore } from "./BottomNav";
import { NavCount } from "./NavCount";
import { PortalSwitchList } from "./PortalSwitcher";
import { ShopSwitchList } from "./ShopSwitcher";
import type { PortalRoute } from "../routes";
import type { ShellProps } from "./types";

const MoreItem: DockMore["Item"] = ({ count, active, open, onOpen }) => {
  const hydrated = useHydrated();
  return (
    <button
      type="button"
      disabled={!hydrated}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-liq
      // The gold marks "one of More's pages is open" (the item is a button, so not aria-current).
      data-current={active ? "" : undefined}
      onClick={onOpen}
      className={DOCK_ITEM}
    >
      <Icon icon={Ellipsis} />
      <span data-nav-label>More</span>
      <NavCount n={count} />
    </button>
  );
};

/** The rest of the role's pages, the shop switcher and the role switcher. */
const MoreSheet: DockMore["Sheet"] = ({ rest, active, chrome, open, onClose }) => (
  <BottomSheet open={open} onClose={onClose} title="More" historyBack>
    <div className="flex flex-col gap-6 pb-2">
      <ul className="flex flex-col gap-1">
        {rest.map((r) => (
          <li key={r.path}>
            <TransitionLink
              href={r.path}
              aria-current={r.path === active ? "page" : undefined}
              onClick={onClose}
              className={cx(
                "pressable text-small flex min-h-11 items-center gap-3 rounded-md px-3 font-semibold",
                r.path === active ? "bg-champagne text-ink" : "text-ink-2 hover:bg-surface-2",
              )}
            >
              <Icon icon={navIcon(r.icon)} />
              {r.label}
              <span className="ml-auto flex">
                <NavCount n={chrome.counts[r.path]} path={r.path} />
              </span>
            </TransitionLink>
          </li>
        ))}
      </ul>
      {chrome.portal === "shop" && chrome.shops.length > 1 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-caption text-ink-2 px-3 font-semibold">Your shops</h3>
          <ShopSwitchList
            shops={chrome.shops}
            activeShopId={chrome.activeShopId}
            onSwitched={onClose}
            inlineErrors
          />
        </section>
      ) : null}
      {chrome.portals.length > 1 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-caption text-ink-2 px-3 font-semibold">Switch to</h3>
          <PortalSwitchList portals={chrome.portals} current={chrome.portal} />
        </section>
      ) : null}
      {/* Shops share a phone or tablet, so signing out is always here (H-142). */}
      <SignOutButton to="/staff/sign-in" />
    </div>
  </BottomSheet>
);

const MORE: DockMore = { Item: MoreItem, Sheet: MoreSheet };

/** The shop and admin dock (`BottomNav`), with "More". */
export function StaffDock(props: {
  items: readonly PortalRoute[];
  chrome: ShellProps;
}): React.JSX.Element {
  const active = activeItem(props.items, usePathname())?.path ?? null;
  return <BottomNav {...props} active={active} iconOf={navIcon} more={MORE} />;
}
