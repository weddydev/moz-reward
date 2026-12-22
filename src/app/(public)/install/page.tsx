import { InstallLanding } from "@/features/install/InstallLanding";
import { qrPath } from "@/features/member-card/qr-path";
import { env } from "@/server/env";
import { colourTokens } from "@/styles/tokens";
import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "Install the app",
  description: "Install Moz Rewards on your phone: your gold at every shop, one tap away.",
};

export const viewport: Viewport = { themeColor: colourTokens.obsidian };

/** `/install` (DI-06): the customer app's install page. Public, country-neutral, not behind DEMO_MODE. */
export default function Page(): React.JSX.Element {
  const e = env();
  return (
    <InstallLanding
      audience="customers"
      qr={qrPath(`${new URL(e.APP_URL).origin}/install`)}
      playUrl={e.PLAY_STORE_URL}
    />
  );
}
