import { shopManifest } from "@/lib/shop-manifest";

// The same answer for everyone and every environment: built once.
export const dynamic = "force-static";

/** `/shop.webmanifest` (DI-06): the shop app's manifest, linked only by `/install/shops`. */
export function GET(): Response {
  return new Response(JSON.stringify(shopManifest()), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
