import { colourTokens } from "@/styles/tokens";
import type { MetadataRoute } from "next";

/**
 * The web app manifest (P1-14; completed in P5-02). The maskable icons are for phones that cut the icon to their own
 * shape; the screenshots (demo data only) show in Chrome's install dialog, `narrow` on phones and `wide` on computers.
 * iPhones take `src/app/apple-icon.png` instead. Colours come from the tokens. A file added here is added to staging's
 * `@pwa` list too (infra/caddy/Caddyfile.staging; a test compares them).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Moz Rewards",
    short_name: "Moz Rewards",
    description: "Collect gold with every visit.",
    lang: "en-GB",
    start_url: "/wallet",
    scope: "/",
    display: "standalone",
    background_color: colourTokens.pearl,
    theme_color: colourTokens.pearl,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    screenshots: [
      {
        src: "/screenshots/wallet-narrow.png",
        sizes: "780x1688",
        type: "image/png",
        form_factor: "narrow",
        label: "Your gold at every shop, in one Wallet",
      },
      {
        src: "/screenshots/vault-narrow.png",
        sizes: "780x1688",
        type: "image/png",
        form_factor: "narrow",
        label: "Watch your ingot fill towards the next reward",
      },
      {
        src: "/screenshots/wallet-wide.png",
        sizes: "1280x800",
        type: "image/png",
        form_factor: "wide",
        label: "Your gold at every shop, in one Wallet",
      },
    ],
  };
}
