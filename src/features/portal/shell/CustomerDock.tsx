"use client";

import { customerNavIcon } from "../customer-nav-icons";
import { BottomNav } from "./BottomNav";
import type { PortalRoute } from "../routes";
import type { ShellProps } from "./types";

/** The customer dock (`BottomNav`): every page fits, so there is no "More". */
export function CustomerDock(props: {
  items: readonly PortalRoute[];
  chrome: ShellProps;
}): React.JSX.Element {
  return <BottomNav {...props} iconOf={customerNavIcon} />;
}
