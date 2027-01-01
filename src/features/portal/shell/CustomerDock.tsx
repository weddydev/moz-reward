"use client";

import { usePathname } from "next/navigation";
import { customerNavIcon } from "../customer-nav-icons";
import { activeRoute, type PortalRoute } from "../routes";
import { BottomNav } from "./BottomNav";
import type { ShellProps } from "./types";

/** The customer dock (`BottomNav`): every page fits, so there is no "More". */
export function CustomerDock(props: {
  items: readonly PortalRoute[];
  chrome: ShellProps;
}): React.JSX.Element {
  const active = activeRoute(usePathname())?.path ?? null;
  return <BottomNav {...props} active={active} iconOf={customerNavIcon} />;
}
