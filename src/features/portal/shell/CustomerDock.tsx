"use client";

import { usePathname } from "next/navigation";
import { activeItem } from "../active-item";
import { customerNavIcon } from "../customer-nav-icons";
import { BottomNav } from "./BottomNav";
import type { NavChild, PortalRoute } from "../routes";
import type { ShellProps } from "./types";

/** The customer dock (`BottomNav`): every page fits, so there is no "More". */
export function CustomerDock({
  navChildren,
  ...props
}: {
  items: readonly PortalRoute[];
  navChildren: readonly NavChild[];
  chrome: ShellProps;
}): React.JSX.Element {
  const active = activeItem(props.items, usePathname(), navChildren)?.path ?? null;
  return <BottomNav {...props} active={active} iconOf={customerNavIcon} />;
}
