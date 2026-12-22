import manifest from "@/app/manifest";
import type { MetadataRoute } from "next";

/** Where the shop app's manifest is served (DI-06). Also in staging's `@pwa` list (infra/caddy/Caddyfile.staging). */
export const SHOP_MANIFEST_PATH = "/shop.webmanifest";

/**
 * The shop app's manifest (DI-06; DECISIONS 22 Dec "DI-06 shop manifest"): installed from `/install/shops`, it is a
 * separate app (its own `id`) that opens the dashboard (signed out → the staff sign-in, then the dashboard). The
 * customer manifest stays exactly as it was, so existing installs are untouched. No shop-badged icons exist: the
 * customer app's icons and colours, no screenshots (those show the customer Wallet).
 */
export function shopManifest(): MetadataRoute.Manifest {
  const root = manifest();
  return {
    id: "/dashboard",
    name: "Moz Rewards for Shops",
    short_name: "Moz Shops",
    description: "Approve visits, see live alerts and scan member cards.",
    lang: root.lang,
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: root.background_color,
    theme_color: root.theme_color,
    icons: root.icons,
  };
}
