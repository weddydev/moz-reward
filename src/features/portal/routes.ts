import { trimTrailingSlashes } from "@/lib/trim-slashes";
/**
 * The one table of portal routes (P0-12). The navigation, the page gates (`src/server/portal/gate.ts`) and
 * the authz matrix (`tests/authz/`) are all built from it, so a route can't have a nav item without a gate
 * or a gate without a matrix entry. Shared by server and client code: no imports from `@/server`.
 *
 * Nav order follows PRODUCT §14 (shop) and §16 (admin); mobile bottom navs follow DESIGN §5.
 * Hiding an item from a role's nav is a courtesy. The gate on the page is the control.
 */
export type Portal = "customer" | "shop" | "admin";
export type ShopRouteRole = "owner" | "staff";
export type AdminRouteRole = "owner" | "support" | "moderator" | "finance";

type Base = {
  path: `/${string}`;
  label: string;
  /** Lucide icon name, resolved in the nav component. */
  icon: string;
  /** Shown in the mobile bottom nav (the rest sit under "More"). */
  mobile?: true;
  /** Bottom-nav label when it differs from the sidebar label. */
  mobileLabel?: string;
  /**
   * "mobile-only": not in the desktop sidebar or rail. "hidden": a page inside another item's area (e.g. Me →
   * devices): gated and in the matrix like any route, never a nav item; its parent item shows as active.
   */
  nav?: "mobile-only" | "hidden";
  /**
   * A hidden page that isn't under its parent's path (a shop, its vault: opened from the Wallet): the nav item
   * that stays current on it.
   */
  navParent?: `/${string}`;
  /** The raised centre button of the mobile bottom nav (Scan, DESIGN §5). */
  raised?: true;
};
export type CustomerRoute = Base & {
  portal: "customer";
  /** "public": visitors may open it (PRODUCT §2). "signed-in": needs a session. */
  access: "public" | "signed-in";
};
export type ShopRoute = Base & { portal: "shop"; roles: readonly ShopRouteRole[] };
export type AdminRoute = Base & { portal: "admin"; roles: readonly AdminRouteRole[] };
export type PortalRoute = CustomerRoute | ShopRoute | AdminRoute;

const SHOP_ALL = ["owner", "staff"] as const;
const SHOP_OWNER = ["owner"] as const;

export const CUSTOMER_ROUTES: readonly CustomerRoute[] = [
  {
    portal: "customer",
    path: "/wallet",
    label: "Wallet",
    icon: "Wallet",
    access: "signed-in",
    mobile: true,
  },
  {
    portal: "customer",
    path: "/offers",
    label: "Offers",
    icon: "Tag",
    access: "public",
    mobile: true,
  },
  {
    portal: "customer",
    path: "/scan",
    label: "Scan",
    icon: "ScanLine",
    access: "signed-in",
    mobile: true,
    nav: "mobile-only",
    raised: true,
  },
  {
    portal: "customer",
    path: "/market",
    label: "Market",
    icon: "Store",
    access: "public",
    mobile: true,
  },
  {
    portal: "customer",
    path: "/notifications",
    label: "Notifications",
    icon: "Bell",
    access: "signed-in",
  },
  {
    portal: "customer",
    path: "/me",
    label: "Me",
    icon: "CircleUser",
    access: "signed-in",
    mobile: true,
  },
  {
    // P4-01: one listing (screen 10), inside the Market. Public: what a visitor may read is decided per listing.
    portal: "customer",
    path: "/market/[id]",
    label: "Listing",
    icon: "Store",
    access: "public",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P4-01: a seller's profile (first name + initial or business name, member since, live listings).
    portal: "customer",
    path: "/market/sellers/[code]",
    label: "Seller",
    icon: "Store",
    access: "public",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P4-01 step G2: a new listing (screen 11): photos, details, seller type, the Rules box. Customer accounts sell.
    portal: "customer",
    path: "/market/sell",
    label: "Sell an item",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P4-01 step G2: the seller's edit of one of their own open listings (anyone else's id is not found).
    portal: "customer",
    path: "/market/sell/[id]",
    label: "Edit listing",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P4-01 step G2: the seller's own listings in every state: edit, mark sold, renew, delete.
    portal: "customer",
    path: "/market/mine",
    label: "My listings",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P4-04 step E: a moderation decision against the seller: what happened, the reason, and the appeal.
    portal: "customer",
    path: "/market/appeals/[id]",
    label: "Appeal a decision",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/market",
  },
  {
    // P3-07: notification settings (push on this device, kinds of offers, each shop's consent and mute, sounds).
    portal: "customer",
    path: "/notifications/settings",
    label: "Notification settings",
    icon: "Bell",
    access: "signed-in",
    nav: "hidden",
    navParent: "/notifications",
  },
  {
    // P3-06: saved offers, claims and private offers, inside the Offers area.
    portal: "customer",
    path: "/offers/saved",
    label: "Saved offers",
    icon: "Tag",
    access: "signed-in",
    nav: "hidden",
  },
  {
    // P3-05: one offer (screen 8), inside the Offers area. Public: what a visitor may read is decided per offer.
    portal: "customer",
    path: "/offers/[id]",
    label: "Offer",
    icon: "Tag",
    access: "public",
    nav: "hidden",
  },
  {
    portal: "customer",
    path: "/shops/[id]",
    label: "Shop",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/wallet",
  },
  {
    portal: "customer",
    path: "/vault/[id]",
    label: "Gold Vault",
    icon: "Store",
    access: "signed-in",
    nav: "hidden",
    navParent: "/wallet",
  },
  {
    // P4-06: Stack the Gold, opened from the Wallet's game card.
    portal: "customer",
    path: "/game",
    label: "Stack the Gold",
    icon: "Wallet",
    access: "signed-in",
    nav: "hidden",
    navParent: "/wallet",
  },
  {
    // P4-07: a joined shop's weekly Stack the Gold leaderboard (`?shop=`), opened from the game.
    portal: "customer",
    path: "/game/leaderboard",
    label: "Leaderboard",
    icon: "Wallet",
    access: "signed-in",
    nav: "hidden",
    navParent: "/wallet",
  },
  {
    portal: "customer",
    path: "/me/security",
    label: "Your devices",
    icon: "CircleUser",
    access: "signed-in",
    nav: "hidden",
  },
  {
    // P5-01: Me → Edit profile (name, phone, birthday).
    portal: "customer",
    path: "/me/profile",
    label: "Edit profile",
    icon: "CircleUser",
    access: "signed-in",
    nav: "hidden",
  },
  {
    // P5-01: Me → Privacy and data (copy of their data, delete the account).
    portal: "customer",
    path: "/me/privacy",
    label: "Privacy and data",
    icon: "CircleUser",
    access: "signed-in",
    nav: "hidden",
  },
  {
    // P5-01: the deletion confirm (`/delete-account` sends a signed-in customer here).
    portal: "customer",
    path: "/me/privacy/delete",
    label: "Delete my account",
    icon: "CircleUser",
    access: "signed-in",
    nav: "hidden",
  },
  {
    // P5-01 step E (C-314): a data protection complaint, from Privacy and data.
    portal: "customer",
    path: "/me/privacy/complaint",
    label: "Make a complaint about my data",
    icon: "CircleUser",
    access: "signed-in",
    nav: "hidden",
  },
];

export const SHOP_ROUTES: readonly ShopRoute[] = [
  {
    portal: "shop",
    path: "/dashboard",
    label: "Overview",
    mobileLabel: "Home",
    icon: "LayoutDashboard",
    roles: SHOP_ALL,
    mobile: true,
  },
  {
    portal: "shop",
    path: "/dashboard/requests",
    label: "Requests",
    icon: "Inbox",
    roles: SHOP_ALL,
    mobile: true,
  },
  {
    portal: "shop",
    path: "/dashboard/scan",
    label: "Scan",
    icon: "ScanLine",
    roles: SHOP_ALL,
    mobile: true,
    nav: "mobile-only",
    raised: true,
  },
  {
    portal: "shop",
    path: "/dashboard/customers",
    label: "Customers",
    icon: "Users",
    roles: SHOP_ALL,
    mobile: true,
  },
  {
    // P2-03: a member's profile, inside the Customers area (Customers stays the current nav item).
    portal: "shop",
    path: "/dashboard/customers/[id]",
    label: "Customer",
    icon: "Users",
    roles: SHOP_ALL,
    nav: "hidden",
  },
  {
    portal: "shop",
    path: "/dashboard/suggestions",
    label: "Suggestions",
    icon: "Lightbulb",
    roles: SHOP_ALL,
  },
  { portal: "shop", path: "/dashboard/offers", label: "Offers", icon: "Tag", roles: SHOP_ALL },
  {
    // P3-04: create an offer or a Daily Drop. The team opens it; only the owner, or staff the owner allowed
    // ("Can manage offers"), get the form (the others see why), and every action checks again.
    portal: "shop",
    path: "/dashboard/offers/new",
    label: "New offer",
    icon: "Tag",
    roles: SHOP_ALL,
    nav: "hidden",
  },
  {
    // P3-04: one offer (edit, End early); read-only for staff without the permission and in an admin's view.
    portal: "shop",
    path: "/dashboard/offers/[id]",
    label: "Offer",
    icon: "Tag",
    roles: SHOP_ALL,
    nav: "hidden",
  },
  {
    portal: "shop",
    path: "/dashboard/announcements",
    label: "Announcements",
    icon: "Megaphone",
    roles: SHOP_ALL,
  },
  {
    portal: "shop",
    path: "/dashboard/loyalty",
    label: "Loyalty programme",
    icon: "Gem",
    // Owner only (P1-05, PRODUCT §2: staff handle requests, scans and the customer list).
    roles: SHOP_OWNER,
  },
  {
    portal: "shop",
    path: "/dashboard/feedback",
    label: "Feedback",
    icon: "MessageSquare",
    roles: SHOP_ALL,
  },
  {
    portal: "shop",
    path: "/dashboard/feedback/[id]",
    label: "Customer feedback",
    icon: "MessageSquare",
    roles: SHOP_ALL,
    nav: "hidden",
  },
  {
    portal: "shop",
    path: "/dashboard/analytics",
    label: "Analytics",
    icon: "ChartLine",
    roles: SHOP_ALL,
  },
  {
    portal: "shop",
    path: "/dashboard/kit",
    label: "QR & NFC kit",
    icon: "QrCode",
    roles: SHOP_ALL,
  },
  { portal: "shop", path: "/dashboard/staff", label: "Staff", icon: "UserCog", roles: SHOP_OWNER },
  {
    portal: "shop",
    path: "/dashboard/settings",
    label: "Settings",
    icon: "Settings",
    roles: SHOP_OWNER,
  },
];

/** PRODUCT §2 is silent on QR & NFC and the Fraud monitor: DECISIONS 12 Nov 2026 (P0-12 role matrix). */
export const ADMIN_ROUTES: readonly AdminRoute[] = [
  {
    portal: "admin",
    path: "/admin",
    label: "Overview",
    icon: "LayoutDashboard",
    roles: ["owner", "support", "moderator", "finance"],
    mobile: true,
  },
  {
    portal: "admin",
    path: "/admin/applications",
    label: "Applications",
    mobileLabel: "Apps",
    icon: "FileCheck",
    // P2-09 design "Roles": finance reads applications too (it activates them; it records the payment).
    roles: ["owner", "support", "finance"],
    mobile: true,
  },
  {
    // P2-09: one application (screen 20), inside the Applications area (Applications stays the current nav item).
    portal: "admin",
    path: "/admin/applications/[id]",
    label: "Application",
    icon: "FileCheck",
    roles: ["owner", "support", "finance"],
    nav: "hidden",
  },
  {
    portal: "admin",
    path: "/admin/shops",
    label: "Shops",
    icon: "Store",
    roles: ["owner", "support"],
    mobile: true,
  },
  {
    // P2-12: one shop's admin page (plan §4), inside the Shops area (Shops stays the current nav item).
    portal: "admin",
    path: "/admin/shops/[id]",
    label: "Shop",
    icon: "Store",
    roles: ["owner", "support"],
    nav: "hidden",
  },
  {
    portal: "admin",
    path: "/admin/plans",
    label: "Plans & payments",
    icon: "CreditCard",
    roles: ["owner", "finance"],
  },
  {
    portal: "admin",
    path: "/admin/qr-nfc",
    label: "QR & NFC",
    icon: "QrCode",
    roles: ["owner", "support"],
  },
  {
    portal: "admin",
    path: "/admin/customers",
    label: "Customers",
    icon: "Users",
    roles: ["owner", "support"],
  },
  {
    // P2-13: one customer's admin page (plan §2, §8), inside the Customers area (Customers stays the current nav item).
    portal: "admin",
    path: "/admin/customers/[id]",
    label: "Customer",
    icon: "Users",
    roles: ["owner", "support"],
    nav: "hidden",
  },
  {
    // P2-13: pending data requests by due date (plan §8), inside the Customers area.
    portal: "admin",
    path: "/admin/customers/requests",
    label: "Data requests",
    icon: "Users",
    roles: ["owner", "support"],
    nav: "hidden",
  },
  {
    // P5-01 step E (C-314): one data protection complaint (text, who, dates), from the requests page.
    portal: "admin",
    path: "/admin/customers/complaints/[id]",
    label: "Complaint",
    icon: "Users",
    roles: ["owner", "support"],
    nav: "hidden",
  },
  {
    portal: "admin",
    path: "/admin/moderation",
    label: "Moderation",
    mobileLabel: "Moderate",
    icon: "ShieldCheck",
    roles: ["owner", "moderator"],
    mobile: true,
  },
  {
    // P4-04 step F: one queue item's review page (plan §4.2), inside the Moderation area.
    portal: "admin",
    path: "/admin/moderation/[id]",
    label: "Moderation item",
    icon: "ShieldCheck",
    roles: ["owner", "moderator"],
    nav: "hidden",
  },
  {
    portal: "admin",
    path: "/admin/fraud",
    label: "Fraud monitor",
    icon: "TriangleAlert",
    roles: ["owner", "support", "moderator"],
  },
  {
    // P4-08: one fraud flag (plan §6), inside the Fraud monitor area (Fraud monitor stays the current nav item).
    portal: "admin",
    path: "/admin/fraud/[id]",
    label: "Fraud flag",
    icon: "TriangleAlert",
    roles: ["owner", "support", "moderator"],
    nav: "hidden",
  },
  {
    portal: "admin",
    path: "/admin/featured",
    label: "Featured slots",
    icon: "Star",
    roles: ["owner", "finance"],
  },
  {
    portal: "admin",
    path: "/admin/content",
    label: "Content settings",
    icon: "SlidersHorizontal",
    roles: ["owner", "moderator"],
  },
  {
    portal: "admin",
    path: "/admin/broadcasts",
    label: "Broadcasts",
    icon: "Megaphone",
    roles: ["owner"],
  },
  {
    portal: "admin",
    path: "/admin/audit",
    label: "Audit log",
    icon: "ScrollText",
    roles: ["owner"],
  },
  { portal: "admin", path: "/admin/team", label: "Team", icon: "UserCog", roles: ["owner"] },
  { portal: "admin", path: "/admin/system", label: "System", icon: "Activity", roles: ["owner"] },
];

export const PORTAL_ROUTES: readonly PortalRoute[] = [
  ...CUSTOMER_ROUTES,
  ...SHOP_ROUTES,
  ...ADMIN_ROUTES,
];

export const PORTAL_ROOT = { customer: "/wallet", shop: "/dashboard", admin: "/admin" } as const;

/** A table path with a dynamic segment (`/shops/[id]`): it names a page, not a URL. */
export const isDynamicPath = (path: string): boolean => /\[[^\]/]+\]/.test(path);

/**
 * Where signing in returns to for a route: its own path, or for a dynamic route the portal root. The gate
 * never builds a return path from the request's URL (P0-12), and a table path like `/shops/[id]` is no URL.
 */
export const returnPathOf = (route: PortalRoute): string =>
  isDynamicPath(route.path) ? PORTAL_ROOT[route.portal] : route.path;

/** Whether `pathname` is the table path `pattern` or under it; a `[param]` segment matches any one segment. */
function underRoute(pattern: string, pathname: string): boolean {
  if (!isDynamicPath(pattern)) return pathname === pattern || pathname.startsWith(`${pattern}/`);
  const want = pattern.split("/");
  const got = pathname.split("/");
  if (got.length < want.length) return false;
  return want.every((seg, i) => (isDynamicPath(seg) ? (got[i] ?? "") !== "" : seg === got[i]));
}

export function routeByPath(path: string): PortalRoute | undefined {
  return PORTAL_ROUTES.find((r) => r.path === path);
}

/** The nav items a role may open in a portal, in table order. `role` is ignored for the customer portal. */
export function navFor(portal: "customer", role: null): readonly CustomerRoute[];
export function navFor(portal: "shop", role: ShopRouteRole): readonly ShopRoute[];
export function navFor(portal: "admin", role: AdminRouteRole): readonly AdminRoute[];
export function navFor(
  portal: Portal,
  role: ShopRouteRole | AdminRouteRole | null,
): readonly PortalRoute[];
export function navFor(
  portal: Portal,
  role: ShopRouteRole | AdminRouteRole | null,
): readonly PortalRoute[] {
  return PORTAL_ROUTES.filter((r) => {
    if (r.portal !== portal || r.nav === "hidden") return false;
    if (r.portal === "customer") return true;
    return role !== null && (r.roles as readonly string[]).includes(role);
  });
}

/** P4-01: the Market's pages (`marketplace` flag). While the flag is off they are not found. */
export const isMarketPath = (pathname: string): boolean =>
  pathname === "/market" || pathname.startsWith("/market/");

/**
 * P4-10 (FOLLOWUPS P4-A close S6, OSA complaints duty): a seller's appeal page (`/market/appeals/<id>`, one segment)
 * stays open while the `marketplace` flag is off, so a past decision can still be appealed. Every other Market page
 * is behind the flag.
 */
export const isAppealPath = (pathname: string): boolean =>
  /^\/market\/appeals\/[^/]+$/.test(pathname);

/** The customer nav, without the Market while the `marketplace` flag is off (P4-01 brief). */
export const customerNav = (marketOn: boolean): readonly CustomerRoute[] =>
  navFor("customer", null).filter((r) => marketOn || !isMarketPath(r.path));

/** A page outside its nav item's own path, and that item (`navParent`). */
export type NavChild = { path: string; navParent: string };

/** The customer pages `activeItem` can't place by their path alone (a shop, its vault, the game → Wallet). */
export const CUSTOMER_NAV_CHILDREN: readonly NavChild[] = PORTAL_ROUTES.flatMap(
  ({ path, navParent }) =>
    navParent && !path.startsWith(`${navParent}/`) ? [{ path, navParent }] : [],
);

/**
 * The route a pathname belongs to, for the active nav state: the longest route path that equals it or is a
 * parent segment of it. A portal root (`/dashboard`, `/admin`) matches only itself, or every page under it
 * would light up "Overview". Otherwise a hidden page's `navParent` (a shop page → Wallet).
 */
export function activeRoute(pathname: string): PortalRoute | null {
  const path = pathname.length > 1 ? trimTrailingSlashes(pathname) : pathname;
  const roots: readonly string[] = Object.values(PORTAL_ROOT);
  let best: PortalRoute | null = null;
  for (const r of PORTAL_ROUTES) {
    if (r.nav === "hidden") continue;
    const exact = r.path === path;
    const parent = !roots.includes(r.path) && path.startsWith(`${r.path}/`);
    if ((exact || parent) && (!best || r.path.length > best.path.length)) best = r;
  }
  if (best) return best;
  const child = PORTAL_ROUTES.find((r) => r.navParent && underRoute(r.path, path));
  return child?.navParent ? (routeByPath(child.navParent) ?? null) : null;
}

/**
 * Where a user lands by default (C-02): admins in the admin portal, shop staff in their dashboard, everyone
 * else in the wallet. Pass the principal's **active** roles (inactive memberships are not on a principal).
 */
export function defaultPortalPath(roles: {
  adminRole: string | null;
  shopRoles: readonly unknown[];
}): "/admin" | "/dashboard" | "/wallet" {
  if (roles.adminRole) return PORTAL_ROOT.admin;
  if (roles.shopRoles.length > 0) return PORTAL_ROOT.shop;
  return PORTAL_ROOT.customer;
}

/** The path that sends a signed-in user to their default portal (`src/app/portal/page.tsx`). */
export const PORTAL_HOME = "/portal";

const pathnameOf = (path: string): string => path.split(/[?#]/, 1)[0] ?? path;

/**
 * Where a signed-in person goes for a page they asked for: the page itself, or their default portal when it belongs
 * to a portal they have no role in (a shop's staff asking for `/admin` would only meet a 403). An admin asking for a
 * shop page keeps it: they may have that shop open to look at. `asked` has passed `safeReturnTo`. Navigation only:
 * the target's gate decides.
 */
export function portalPathFor(
  roles: Parameters<typeof defaultPortalPath>[0],
  asked: string,
): string {
  const path = pathnameOf(asked);
  const closed =
    path === PORTAL_HOME ||
    (underRoute(PORTAL_ROOT.admin, path) && !roles.adminRole) ||
    (underRoute(PORTAL_ROOT.shop, path) && !roles.adminRole && roles.shopRoles.length === 0);
  return closed ? defaultPortalPath(roles) : asked;
}

/**
 * Where the staff sign-in form goes once the session is there. The form doesn't know the account's roles, so a shop
 * or admin page is asked for through `/portal` (`portalPathFor`); any other page is opened directly.
 */
export function afterStaffSignIn(returnTo: string): string {
  const path = pathnameOf(returnTo);
  return underRoute(PORTAL_ROOT.admin, path) || underRoute(PORTAL_ROOT.shop, path)
    ? `${PORTAL_HOME}?returnTo=${encodeURIComponent(returnTo)}`
    : returnTo;
}

/**
 * Paths whose responses are per-user and must never be stored by a browser or proxy cache: every portal route
 * and anything under it, plus `/portal`. The proxy sets `Cache-Control: private, no-store` on them.
 */
export function isPortalPath(pathname: string): boolean {
  if (pathname === PORTAL_HOME) return true;
  return PORTAL_ROUTES.some((r) => underRoute(r.path, pathname));
}
