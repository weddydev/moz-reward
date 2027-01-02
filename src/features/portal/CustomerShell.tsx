import { WipeStage } from "@/components/motion/WipeStage";
import { ShellInstallGuide } from "@/features/install/ShellInstallGuide";
import { OfflineWarmup } from "@/features/pwa/OfflineWarmup";
import { PortalShell } from "./PortalShell";
import { CUSTOMER_NAV_CHILDREN, type PortalRoute } from "./routes";
import { CustomerDock } from "./shell/CustomerDock";
import { CustomerHeader } from "./shell/CustomerHeader";
import { CustomerRail } from "./shell/CustomerRail";
import type { ShellProps } from "./shell/types";

/** The customer portal's frame. Nothing staff-only is imported here: it would be in every customer page's initial JS. */
export function CustomerShell({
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
      side={<CustomerRail items={nav} navChildren={CUSTOMER_NAV_CHILDREN} chrome={chrome} />}
      header={<CustomerHeader chrome={chrome} />}
      // The card → shop gold wipe's layer (PD-08).
      overlay={<WipeStage />}
      dock={<CustomerDock items={nav} navChildren={CUSTOMER_NAV_CHILDREN} chrome={chrome} />}
      extras={
        <>
          {chrome.signedIn ? <OfflineWarmup /> : null}
          <ShellInstallGuide />
        </>
      }
    >
      {children}
    </PortalShell>
  );
}
