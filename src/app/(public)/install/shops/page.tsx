import { InstallLanding } from "@/features/install/InstallLanding";
import { qrPath } from "@/features/member-card/qr-path";
import { SHOP_MANIFEST_PATH } from "@/lib/shop-manifest";
import { env } from "@/server/env";
import { colourTokens } from "@/styles/tokens";
import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "Install the shop app",
  description:
    "Install Moz Rewards for Shops: approve visits in a tap, live alerts and member QR scanning.",
  // The shop app (DI-06): installed from here it opens the dashboard, as an app of its own.
  manifest: SHOP_MANIFEST_PATH,
};

export const viewport: Viewport = { themeColor: colourTokens.obsidian };

/** `/install/shops` (DI-06): the shop app's install page, for owners and staff. Public, not behind DEMO_MODE. */
export default function Page(): React.JSX.Element {
  return (
    <InstallLanding
      audience="shops"
      qr={qrPath(`${new URL(env().APP_URL).origin}/install/shops`)}
    />
  );
}
