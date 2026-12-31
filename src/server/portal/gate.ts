import "server-only";
import { cookies, headers } from "next/headers";
import { forbidden, notFound, redirect } from "next/navigation";
import { cache } from "react";
import {
  type AdminRoute,
  type AdminRouteRole,
  type CustomerRoute,
  defaultPortalPath,
  isAppealPath,
  isMarketPath,
  type Portal,
  type PortalRoute,
  portalPathFor,
  routeByPath,
  type ShopRoute,
  type ShopRouteRole,
} from "@/features/portal/routes";
import { safeReturnTo } from "@/lib/return-to";
import {
  type AdminScope,
  type Principal,
  requireAdminRole,
  requireShopRole,
  type ShopScope,
  type ViewAsScope,
} from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { lookupViewSession, viewAsScopeFor } from "@/server/authz/view-as";
import { env } from "@/server/env";
import { type OpenViewSession, recordViewAsPageView } from "@/server/repos/view-as";
import { currentAdminAccess } from "@/server/security/admin-access";
import { siteIsPrivate } from "@/server/security/site-access";
import { isEnabled } from "@/server/services/flags";
import { endExpiredView } from "@/server/services/view-as";
import { activeShopCookie } from "./active-shop";
import {
  decideRouteGate,
  layoutRoute,
  reachableHome,
  type RouteGateDecision,
  VIEW_AS_ROLES,
  viewAsEntity,
} from "./decide";

/**
 * Page gates (P0-12): the group layout **and** every page under it call one, with the page's own path as a
 * literal (it is the `returnTo`, and it picks the roles from the route table). Deny → `redirect()` (sign in,
 * enrol TOTP) or `forbidden()` (the 403 page); allow → the facts and scope the page needs. The decision is
 * `decideRouteGate` (pure, unit-tested); this file only does the I/O.
 *
 * `ctx` exists for the authz matrix (tests/authz/), like the `principal` argument of `require*`: pages never
 * pass it.
 */
type GateCtx = {
  principal?: Principal | null;
  shopCookie?: string;
  viewAs?: OpenViewSession | null;
};

/** One principal load per request, however many gates (layout + page) run. */
const requestPrincipal = cache(currentPrincipal);

/** One view-session lookup per request (P2-12): the admin's open view of a shop, from this auth session. */
const requestView = cache(lookupViewSession);

/**
 * A whole page the browser loads, not something the router fetches (a prefetch, a client navigation, a refresh, an
 * action). Next hides the router's own headers (`rsc`, `next-router-prefetch`) from `headers()`, so the browser's
 * `sec-fetch-mode` tells: `navigate`, also when our service worker passes the load on (`sec-fetch-dest` is `empty`
 * then). No such header (an old browser) counts as a page load. It only picks who answers first, the layout or the
 * page; the page's own gate runs either way, so a made-up value opens nothing.
 */
async function isPageLoad(): Promise<boolean> {
  try {
    const mode = (await headers()).get("sec-fetch-mode");
    return mode === null || mode === "navigate";
  } catch {
    return true;
  }
}

async function requestPathname(): Promise<string | null> {
  try {
    return (await headers()).get("x-pathname");
  } catch {
    return null;
  }
}

/**
 * The view-as page audit [4]: one `view_as.page` row per page view, written and committed before the layout or
 * the page reads anything (both await this one cached promise; a failed write fails the page). The path is the
 * request's own (the proxy sets `x-pathname`, overwriting any client value); link prefetch is off in view-as [17].
 */
const viewAsPagesOfRequest = cache((): Map<string, Promise<void>> => new Map());

/**
 * Keyed on the view session's id, not the call's arguments: the layout and the page each mint their own scope
 * object, so a `cache()` keyed on it never hit and a hard load wrote two rows (security review SR-L2).
 */
function recordViewAsPage(p: Principal, view: ViewAsScope, routePath: string): Promise<void> {
  const once = viewAsPagesOfRequest();
  const seen = once.get(view.viewSessionId);
  if (seen) return seen;
  const write = (async () => {
    const path = (await requestPathname()) ?? routePath;
    const admin = await requireAdminRole(VIEW_AS_ROLES, p);
    await recordViewAsPageView(admin, view, { path, entity: viewAsEntity(path) });
  })();
  once.set(view.viewSessionId, write);
  return write;
}

async function readShopCookie(): Promise<string | undefined> {
  try {
    return (await cookies()).get(activeShopCookie(env().APP_URL).name)?.value;
  } catch {
    // Outside a request there are no cookies: no active shop chosen.
    return undefined;
  }
}

function routeOf<P extends PortalRoute["portal"]>(
  path: string,
  portal: P,
): Extract<PortalRoute, { portal: P }> {
  const route = routeByPath(path);
  // A programming error (a page passed a path that isn't in the table), never a request input.
  if (route?.portal !== portal) throw new Error(`gate: ${path} is not a ${portal} route`);
  return route as Extract<PortalRoute, { portal: P }>;
}

type Allowed = Extract<RouteGateDecision, { kind: "allow" }> & {
  /** Set when an admin views the shop read-only (P2-12): the scope every read of the request uses. */
  view?: { scope: ViewAsScope; session: OpenViewSession };
};

async function decide(
  route: PortalRoute,
  ctx: GateCtx,
  from: "page" | "layout" = "page",
): Promise<Allowed> {
  const principal = ctx.principal === undefined ? await requestPrincipal() : ctx.principal;
  const shopCookie = "shopCookie" in ctx ? ctx.shopCookie : await readShopCookie();
  const view =
    route.portal !== "shop"
      ? null
      : ctx.viewAs !== undefined
        ? ctx.viewAs
        : await requestView(principal);
  const d = decideRouteGate({
    route,
    principal,
    shopCookie,
    now: new Date(),
    allowlist: (await currentAdminAccess()).allowlist,
    viewAs: view ? { shopId: view.shopId, expired: view.expired } : null,
    sitePrivate: siteIsPrivate(),
  });
  if (d.kind === "redirect") redirect(d.to);
  if (d.kind === "forbidden") forbidden();
  if (d.kind === "view-ended") {
    // Lazily ended and audited [20]; the admin lands back on the shop's admin page.
    if (view && principal)
      await endExpiredView(await requireAdminRole(VIEW_AS_ROLES, principal), view.id);
    redirect(`/admin/shops/${d.shopId}?view=ended`);
  }
  if ("viewAs" in d && view) {
    const scope = viewAsScopeFor(d.principal, view);
    // A prefetch stops at the pages' loading boundary, so only the layout runs, and under a view it reads no shop
    // data (the banner comes from the view row): on what the router fetches it records nothing. A real view, client
    // navigations included, always runs the page gate, which records it [17].
    if (from === "page" || (await isPageLoad())) {
      await recordViewAsPage(d.principal, scope, returnPathOfRoute(route));
    }
    return { ...d, view: { scope, session: view } };
  }
  return d;
}

const returnPathOfRoute = (route: PortalRoute): string => route.path;

/** Customer portal page: a visitor on a public page gets `null` (or `/not-open` while the site is private); a signed-in page redirects visitors. */
export async function gateCustomerRoute(
  path: CustomerRoute["path"],
  ctx: GateCtx = {},
): Promise<Principal | null> {
  const d = await decide(routeOf(path, "customer"), ctx);
  return d.principal;
}

export type ShopGate = {
  principal: Principal;
  shopId: string;
  role: ShopRouteRole;
  /**
   * The team's scope, or an admin's read-only view (P2-12): read repositories take both (`ShopReadScope`), every
   * write takes `ShopScope` only, so a page can't hand a view to a write.
   */
  scope: ShopScope | ViewAsScope;
  /** The open view, when an admin views this shop as admin (banner, render-time writes skipped [18]). */
  viewAs: OpenViewSession | null;
};

export async function gateShopRoute(path: ShopRoute["path"], ctx: GateCtx = {}): Promise<ShopGate> {
  const route = routeOf(path, "shop");
  const d = await decide(route, ctx);
  if (!("shopId" in d)) throw new Error("gate: shop decision without a shop");
  if (d.view) {
    return {
      principal: d.principal,
      shopId: d.shopId,
      role: d.role,
      scope: d.view.scope,
      viewAs: d.view.session,
    };
  }
  // The scope comes from the same policy the actions use, so a page can only read what its role may.
  const scope = await requireShopRole(d.shopId, route.roles, d.principal);
  return { principal: d.principal, shopId: d.shopId, role: d.role, scope, viewAs: null };
}

export async function gateAdminRoute(
  path: AdminRoute["path"],
  ctx: GateCtx = {},
): Promise<{ principal: Principal; role: AdminRouteRole; scope: AdminScope }> {
  const route = routeOf(path, "admin");
  const d = await decide(route, ctx);
  if (!("role" in d) || "shopId" in d) {
    throw new Error("gate: admin decision without a role");
  }
  const scope = await requireAdminRole(route.roles, d.principal);
  return { principal: d.principal, role: d.role, scope };
}

/**
 * Group layout gate: `(shop)/layout.tsx`, `(admin)/layout.tsx` and `(customer)/layout.tsx` call it before
 * rendering any shell, so a portal-level deny renders no portal shell or nav. Returns what the shell needs
 * (the principal and, for shop/admin, the role and active shop). Pages still call their own gate.
 */
export async function gatePortalLayout(portal: Portal): Promise<{
  principal: Principal | null;
  shopId?: string;
  role?: ShopRouteRole | AdminRouteRole;
  /** The admin's open read-only view of this shop (P2-12): the shell shows the banner, no realtime stream. */
  viewAs?: OpenViewSession;
}> {
  // The router keeps a layout it fetched and reuses it for the portal's other pages, so that answer must be one that
  // holds for all of them: the portal's own gate (P5-14). The page's gate decides about the page.
  const path = (await isPageLoad()) ? await requestPathname() : null;
  const route = layoutRoute(portal, path);
  if (!route) return { principal: await requestPrincipal() };
  const d = await decide(route, {}, "layout");
  return {
    principal: d.principal,
    ...("shopId" in d ? { shopId: d.shopId } : {}),
    ...("role" in d ? { role: d.role } : {}),
    ...(d.view ? { viewAs: d.view.session } : {}),
  };
}

/**
 * P4-01: the customer layout's Market check, before anything streams. While the `marketplace` flag is off a Market
 * page is a real 404 (no shell), and the answer tells the shell to leave the Market out of the nav. A client
 * navigation doesn't re-run the layout, and a layout the router fetched serves other pages too (P5-14: no 404 there),
 * so every Market page checks again (`marketplaceOn`).
 */
export async function gateMarketplaceLayout(): Promise<boolean> {
  const on = await isEnabled("marketplace");
  const path = !on && (await isPageLoad()) ? await requestPathname() : null;
  if (path !== null && marketOnlyPath(path)) notFound();
  return on;
}

/**
 * A Market page that the flag closes: the raw path or its decoded form (the router decodes `/%6Darket/mine` to a
 * Market page, as the proxy's limits assume; fu-A-p410a security review L3). The appeal page stays open only when
 * both forms are an appeal path (P4-10, OSA complaints duty), so an odd encoding fails closed.
 */
export function marketOnlyPath(raw: string): boolean {
  let decoded: string | null;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = null;
  }
  const market = isMarketPath(raw) || (decoded !== null && isMarketPath(decoded));
  const appeal = isAppealPath(raw) && decoded !== null && isAppealPath(decoded);
  return market && !appeal;
}

/** P4-01: a Market page's own flag check (shown as the in-shell not-found page while off). */
export const marketplaceOn = (): Promise<boolean> => isEnabled("marketplace");

/**
 * Where a signed-in staff member or admin opening a sign-in page should go instead (C-05), or null to show
 * the form: their default portal, only when that portal's gate would let this session in. A session without
 * MFA or past its role's limit sees the form (redirecting it would bounce straight back here). `asked` is the page's
 * raw `returnTo`: it wins when it is one of our pages and not in a portal they have no role in.
 */
export async function signedInStaffDestination(asked?: string): Promise<string | null> {
  const principal = await requestPrincipal();
  if (!principal || (!principal.adminRole && principal.shopRoles.length === 0)) return null;
  const path = defaultPortalPath(principal);
  const route = routeByPath(path);
  if (!route) return null;
  const d = decideRouteGate({
    route,
    principal,
    shopCookie: await readShopCookie(),
    now: new Date(),
    allowlist: (await currentAdminAccess()).allowlist,
    sitePrivate: siteIsPrivate(),
  });
  return d.kind === "allow" ? portalPathFor(principal, safeReturnTo(asked, path)) : null;
}

/** The 403 page's way on (`reachableHome`); the public home page for a visitor. Reuses the request's principal. */
export async function forbiddenHome(): Promise<string> {
  const principal = await requestPrincipal();
  if (!principal) return "/";
  return reachableHome({
    principal,
    shopCookie: await readShopCookie(),
    now: new Date(),
    allowlist: (await currentAdminAccess()).allowlist,
    sitePrivate: siteIsPrivate(),
  });
}
