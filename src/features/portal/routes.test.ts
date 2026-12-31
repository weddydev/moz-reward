import { describe, expect, it } from "vitest";
import {
  ADMIN_ROUTES,
  CUSTOMER_ROUTES,
  PORTAL_ROUTES,
  SHOP_ROUTES,
  activeRoute,
  afterStaffSignIn,
  customerNav,
  defaultPortalPath,
  isDynamicPath,
  isMarketPath,
  isPortalPath,
  navFor,
  portalPathFor,
  returnPathOf,
  routeByPath,
} from "./routes";

describe("[P0-12] portal route table", () => {
  it("shop: every PRODUCT §14 item, in order, plus Scan (mobile nav)", () => {
    expect(SHOP_ROUTES.filter((r) => r.nav === undefined).map((r) => r.label)).toEqual([
      "Overview",
      "Requests",
      "Customers",
      "Suggestions",
      "Offers",
      "Announcements",
      "Loyalty programme",
      "Feedback",
      "Analytics",
      "QR & NFC kit",
      "Staff",
      "Settings",
    ]);
    expect(routeByPath("/dashboard/scan")?.portal).toBe("shop");
  });

  it("admin: every PRODUCT §16 item, in order, plus System (P0-13)", () => {
    expect(ADMIN_ROUTES.filter((r) => r.nav === undefined).map((r) => r.label)).toEqual([
      "Overview",
      "Applications",
      "Shops",
      "Plans & payments",
      "QR & NFC",
      "Customers",
      "Moderation",
      "Fraud monitor",
      "Featured slots",
      "Content settings",
      "Broadcasts",
      "Audit log",
      "Team",
      "System",
    ]);
  });

  it("customer: Wallet, Offers, Scan, Market, Notifications, Me (DESIGN §5 rail order) + hidden pages (Me, a shop); only Offers and Market are public", () => {
    // Hidden pages are gated routes but never nav items; their parent item shows as active.
    expect(navFor("customer", null).map((r) => r.path)).not.toContain("/me/security");
    expect(activeRoute("/me/security")?.path).toBe("/me");
    // P5-01: Me's own pages keep Me current.
    expect(activeRoute("/me/profile")?.path).toBe("/me");
    expect(activeRoute("/me/privacy/delete")?.path).toBe("/me");
    // A shop and its vault open from the Wallet: Wallet stays current there (P1-B close design review).
    expect(activeRoute("/shops/3f2a")?.path).toBe("/wallet");
    expect(activeRoute("/vault/3f2a")?.path).toBe("/wallet");
    // P4-06: the game keeps the Wallet current.
    expect(activeRoute("/game")?.path).toBe("/wallet");
    // P3-07: the notification settings keep Notifications current.
    expect(activeRoute("/notifications/settings")?.path).toBe("/notifications");
    // P2-09: an application (screen 20) keeps Applications current; it has Applications' readers.
    expect(activeRoute("/admin/applications/3f2a")?.path).toBe("/admin/applications");
    const rolesOf = (path: string) => ADMIN_ROUTES.find((r) => r.path === path)?.roles;
    expect(rolesOf("/admin/applications/[id]")).toEqual(rolesOf("/admin/applications"));
    expect(activeRoute("/shops")).toBeNull();
    expect(activeRoute("/vault/")).toBeNull();
    expect(CUSTOMER_ROUTES.map((r) => r.path)).toEqual([
      "/wallet",
      "/offers",
      "/scan",
      "/market",
      "/notifications",
      "/me",
      "/market/[id]",
      "/market/sellers/[code]",
      "/market/sell",
      "/market/sell/[id]",
      "/market/mine",
      "/market/appeals/[id]",
      "/notifications/settings",
      "/offers/saved",
      "/offers/[id]",
      "/shops/[id]",
      "/vault/[id]",
      "/game",
      "/game/leaderboard",
      "/me/security",
      "/me/profile",
      "/me/privacy",
      "/me/privacy/delete",
      "/me/privacy/complaint",
    ]);
    expect(CUSTOMER_ROUTES.filter((r) => r.access === "public").map((r) => r.path)).toEqual([
      "/offers",
      "/market",
      "/market/[id]",
      "/market/sellers/[code]",
      "/offers/[id]",
    ]);
  });

  it("paths are unique, lower-case, and sit under their portal's root", () => {
    const paths = PORTAL_ROUTES.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const r of PORTAL_ROUTES) {
      // Lower-case segments; a dynamic segment is one `[name]` (P1-04: `/shops/[id]`).
      expect(r.path).toMatch(/^(?:\/(?:[a-z0-9-]+|\[[a-z]+\]))+$/);
      if (r.portal === "shop")
        expect(r.path === "/dashboard" || r.path.startsWith("/dashboard/")).toBe(true);
      if (r.portal === "admin")
        expect(r.path === "/admin" || r.path.startsWith("/admin/")).toBe(true);
    }
  });

  it("every shop and admin route names at least one role, and owners can open all of them", () => {
    for (const r of [...SHOP_ROUTES, ...ADMIN_ROUTES]) {
      expect(r.roles.length, r.path).toBeGreaterThan(0);
      expect(r.roles, r.path).toContain("owner");
    }
  });

  it("role matrix (brief): shop staff can't open Loyalty programme (P1-05), Staff or Settings", () => {
    const staffCant = SHOP_ROUTES.filter((r) => !r.roles.includes("staff")).map((r) => r.label);
    expect(staffCant).toEqual(["Loyalty programme", "Staff", "Settings"]);
  });

  it("role matrix (brief): admin roles", () => {
    const open = (role: "support" | "moderator" | "finance") =>
      ADMIN_ROUTES.filter((r) => r.nav === undefined && r.roles.includes(role)).map((r) => r.label);
    expect(open("support")).toEqual([
      "Overview",
      "Applications",
      "Shops",
      "QR & NFC",
      "Customers",
      "Fraud monitor",
    ]);
    expect(open("moderator")).toEqual([
      "Overview",
      "Moderation",
      "Fraud monitor",
      "Content settings",
    ]);
    // P2-09: finance reads applications (it activates them; design "Roles").
    expect(open("finance")).toEqual([
      "Overview",
      "Applications",
      "Plans & payments",
      "Featured slots",
    ]);
  });

  it("navFor hides what the role can't open (the page gate is still the control)", () => {
    expect(navFor("shop", "staff").map((r) => r.label)).not.toContain("Settings");
    expect(navFor("shop", "owner").map((r) => r.label)).toContain("Settings");
    expect(navFor("admin", "finance").map((r) => r.label)).toEqual([
      "Overview",
      "Applications",
      "Plans & payments",
      "Featured slots",
    ]);
    expect(navFor("customer", null).map((r) => r.label)).toContain("Wallet");
  });

  it("mobile bottom navs match DESIGN §5", () => {
    const mobile = (portal: "customer" | "shop" | "admin", role: "owner" | null) =>
      navFor(portal, role)
        .filter((r) => r.mobile)
        .map((r) => r.mobileLabel ?? r.label);
    expect(mobile("customer", null)).toEqual(["Wallet", "Offers", "Scan", "Market", "Me"]);
    expect(mobile("shop", "owner")).toEqual(["Home", "Requests", "Scan", "Customers"]);
    // DESIGN §5 items; "Apps" and "Moderate" are the short labels that fit a 64px slot at 320px (DECISIONS).
    expect(mobile("admin", "owner")).toEqual(["Overview", "Apps", "Shops", "Moderate"]);
  });

  it("activeRoute: the longest matching route; a portal root only matches itself", () => {
    expect(activeRoute("/dashboard")?.path).toBe("/dashboard");
    expect(activeRoute("/dashboard/customers")?.path).toBe("/dashboard/customers");
    expect(activeRoute("/dashboard/customers/abc")?.path).toBe("/dashboard/customers");
    expect(activeRoute("/admin/shops/123/payments")?.path).toBe("/admin/shops");
    expect(activeRoute("/dashboard/unknown")).toBeNull();
    expect(activeRoute("/dashboardx")).toBeNull();
    expect(activeRoute("/wallet/")?.path).toBe("/wallet");
    expect(activeRoute("/")).toBeNull();
  });

  it("defaultPortalPath: admin first, then shop, else the wallet; from active roles only", () => {
    expect(defaultPortalPath({ adminRole: "support", shopRoles: [{}] })).toBe("/admin");
    expect(defaultPortalPath({ adminRole: null, shopRoles: [{}] })).toBe("/dashboard");
    expect(defaultPortalPath({ adminRole: null, shopRoles: [] })).toBe("/wallet");
  });

  it("portalPathFor: a page of a portal someone has no role in becomes their own portal", () => {
    const staff = { adminRole: null, shopRoles: [{}] };
    const admin = { adminRole: "support", shopRoles: [] };
    const customer = { adminRole: null, shopRoles: [] };
    for (const asked of ["/admin", "/admin/system?x=1", "/admin#top"]) {
      expect(portalPathFor(staff, asked), asked).toBe("/dashboard");
      expect(portalPathFor(customer, asked), asked).toBe("/wallet");
      expect(portalPathFor(admin, asked), asked).toBe(asked);
    }
    expect(portalPathFor(staff, "/dashboard/settings?tab=team")).toBe(
      "/dashboard/settings?tab=team",
    );
    expect(portalPathFor(customer, "/dashboard/settings")).toBe("/wallet");
    // An admin may have a shop open to look at (view as): the shop page's own gate answers.
    expect(portalPathFor(admin, "/dashboard/offers")).toBe("/dashboard/offers");
    // Pages outside the two portals, and look-alikes, stay what they are.
    for (const asked of ["/staff/invite", "/offers/1", "/administrator", "/dashboards"]) {
      expect(portalPathFor(staff, asked), asked).toBe(asked);
    }
  });

  it("portalPathFor: /portal itself is never a way on (no loop)", () => {
    const staff = { adminRole: null, shopRoles: [{}] };
    expect(portalPathFor(staff, "/portal")).toBe("/dashboard");
    expect(portalPathFor(staff, "/portal?returnTo=%2Fportal")).toBe("/dashboard");
    expect(portalPathFor(staff, "/portal/x")).toBe("/portal/x");
  });

  it("afterStaffSignIn: a portal page goes by /portal, which knows the new session's roles; others go straight", () => {
    expect(afterStaffSignIn("/admin/system?x=1")).toBe(
      "/portal?returnTo=%2Fadmin%2Fsystem%3Fx%3D1",
    );
    expect(afterStaffSignIn("/dashboard")).toBe("/portal?returnTo=%2Fdashboard");
    expect(afterStaffSignIn("/portal")).toBe("/portal");
    expect(afterStaffSignIn("/staff/invite")).toBe("/staff/invite");
    expect(afterStaffSignIn("/wallet")).toBe("/wallet");
  });
});

describe("[P1-04] dynamic table routes (/shops/[id])", () => {
  it("is in the customer table, signed-in and hidden from the nav", () => {
    expect(routeByPath("/shops/[id]")).toMatchObject({
      portal: "customer",
      access: "signed-in",
      nav: "hidden",
    });
    expect(navFor("customer", null).map((r) => r.path)).not.toContain("/shops/[id]");
  });

  it("a concrete shop URL is a portal path (never cached), the bare prefix and look-alikes are not", () => {
    expect(isPortalPath("/shops/0b8f5c1e-7f2a-4c55-9d1e-2b9a3f6c7d10")).toBe(true);
    expect(isPortalPath("/shops/x/anything")).toBe(true);
    expect(isPortalPath("/shops")).toBe(false);
    expect(isPortalPath("/shops/")).toBe(false);
    expect(isPortalPath("/shopsx/abc")).toBe(false);
  });

  it("signing in from a dynamic route returns to the portal root, a static route to itself", () => {
    const shop = routeByPath("/shops/[id]");
    const me = routeByPath("/me/security");
    if (!shop || !me) throw new Error("routes missing");
    expect(isDynamicPath(shop.path)).toBe(true);
    expect(returnPathOf(shop)).toBe("/wallet");
    expect(returnPathOf(me)).toBe("/me/security");
  });
});

describe("[P4-01] the Market behind its flag", () => {
  it("customerNav drops the Market while the flag is off and keeps every other item in order", () => {
    const on = customerNav(true).map((r) => r.path);
    expect(on).toEqual(navFor("customer", null).map((r) => r.path));
    expect(on).toContain("/market");
    expect(customerNav(false).map((r) => r.path)).toEqual(on.filter((p) => p !== "/market"));
  });

  it("isMarketPath: the Market and every page under it, never a look-alike", () => {
    for (const p of [
      "/market",
      "/market/",
      "/market/0199d3e0",
      "/market/sellers/abc",
      "/market/sell",
      "/market/sell/0199d3e0",
      "/market/mine",
    ])
      expect(isMarketPath(p), p).toBe(true);
    for (const p of ["/marketplace", "/markets", "/offers", "/", "/me/market"])
      expect(isMarketPath(p), p).toBe(false);
  });

  it("a listing and a seller profile keep the Market current", () => {
    expect(activeRoute("/market/0199d3e0-0000-7000-8000-000000000001")?.path).toBe("/market");
    expect(activeRoute("/market/sellers/abcdefghjkmn")?.path).toBe("/market");
    // P4-01 step G2: the sell form, an edit and My listings too.
    expect(activeRoute("/market/sell")?.path).toBe("/market");
    expect(activeRoute("/market/sell/0199d3e0-0000-7000-8000-000000000001")?.path).toBe("/market");
    expect(activeRoute("/market/mine")?.path).toBe("/market");
  });
});
