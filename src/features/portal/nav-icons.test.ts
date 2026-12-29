import { describe, expect, it } from "vitest";
import { DOCK_ICONS } from "@/components/ui/dock-icons";
import { CUSTOMER_NAV_ICON } from "./customer-nav-icons";
import { NAV_ICONS } from "./nav-icons";
import { CUSTOMER_ROUTES, PORTAL_ROUTES } from "./routes";

describe("[P0-12] portal nav icons", () => {
  it("every route in the table has an icon component", () => {
    const missing = PORTAL_ROUTES.filter((r) => !(r.icon in NAV_ICONS)).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("the map holds no icon the table doesn't use", () => {
    const used = new Set(PORTAL_ROUTES.map((r) => r.icon));
    expect(Object.keys(NAV_ICONS).filter((name) => !used.has(name))).toEqual([]);
  });

  it("[P5-08] the dock draws every customer nav icon but the bell", () => {
    const lucide = CUSTOMER_ROUTES.filter((r) => r.nav !== "hidden" && !(r.icon in DOCK_ICONS));
    expect([...new Set(lucide.map((r) => r.icon))]).toEqual([CUSTOMER_NAV_ICON]);
  });
});
