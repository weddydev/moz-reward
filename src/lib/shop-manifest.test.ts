import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { SHOP_MANIFEST_PATH, shopManifest } from "./shop-manifest";

describe("[DI-06] the shop app's own manifest", () => {
  it("[DI-06] is a separate app (own id) that opens the dashboard, named for shops", () => {
    const shop = shopManifest();
    expect(SHOP_MANIFEST_PATH).toBe("/shop.webmanifest");
    expect(shop.id).toBe("/dashboard");
    expect(shop.id).not.toBe(manifest().id);
    expect(shop.start_url).toBe("/dashboard");
    expect(shop.scope).toBe("/");
    expect(shop.name).toBe("Moz Rewards for Shops");
    expect(shop.short_name).toBe("Moz Shops");
    expect(shop.display).toBe("standalone");
  });

  it("[DI-06] reuses the customer app's icons and colours; the customer manifest is unchanged", () => {
    const shop = shopManifest();
    const root = manifest();
    expect(shop.icons).toEqual(root.icons);
    expect(shop.theme_color).toBe(root.theme_color);
    expect(shop.background_color).toBe(root.background_color);
    expect(root.id).toBe("/");
    expect(root.start_url).toBe("/wallet");
    expect(root.name).toBe("Moz Rewards");
  });
});
