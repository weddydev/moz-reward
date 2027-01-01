import { PortalShell } from "./PortalShell";
import { ActiveShopSync } from "./shell/ActiveShopSync";
import { SideNav } from "./shell/SideNav";
import { StaffDock } from "./shell/StaffDock";
import { StaffHeader } from "./shell/StaffHeader";
import { ViewAsBanner } from "./shell/ViewAsBanner";
import type { PortalRoute } from "./routes";
import type { ShellProps } from "./shell/types";

/** The shop and admin portals' frame: the sidebar, the dock with "More", and an admin's read-only view banner. */
export function StaffShell({
  nav,
  chrome,
  children,
}: {
  nav: readonly PortalRoute[];
  chrome: ShellProps;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <PortalShell
      chrome={chrome}
      side={<SideNav items={nav} chrome={chrome} />}
      banner={
        chrome.viewAs ? (
          <ViewAsBanner shopName={chrome.viewAs.shopName} endsAt={chrome.viewAs.endsAt} />
        ) : null
      }
      header={<StaffHeader chrome={chrome} />}
      dock={<StaffDock items={nav} chrome={chrome} />}
      extras={chrome.portal === "shop" && !chrome.viewAs ? <ActiveShopSync /> : null}
    >
      {children}
    </PortalShell>
  );
}
