import "server-only";
import {
  activeRoute,
  type AdminRouteRole,
  type Portal,
  PORTAL_ROOT,
  returnPathOf,
  type PortalRoute,
  routeByPath,
  type ShopRouteRole,
} from "@/features/portal/routes";
import { notOpenPath } from "@/lib/not-open";
import { PASSKEY_ENROL_PATH } from "@/lib/passkeys";
import { safeReturnTo } from "@/lib/return-to";
import { trimTrailingSlashes } from "@/lib/trim-slashes";
import {
  type Decision,
  type Principal,
  decideAdminRole,
  decideShopRole,
} from "@/server/authz/policies";
import type { AdminAllowlist } from "@/server/security/admin-allowlist";

/**
 * The page gate's decision for one portal route (P0-12 design, docs/phases/P0.md). Pure, so every role ×
 * session state × route is unit-tested; `gate.ts` turns it into `redirect()` / `forbidden()`.
 *
 * Order: session first (signed out or past the role's session limit → sign in, never 403), then the active
 * shop (no membership → 403), then the role via the same `decide*` policies the actions use. MFA missing →
 * `/staff/security`; past the session limit → `/staff/sign-in?returnTo`. A 403 never says which role a route
 * needs. `returnTo` is the route's own path from the table, never anything from the request.
 */
export type RouteGateDecision =
  | { kind: "allow"; principal: Principal | null }
  | {
      kind: "allow";
      principal: Principal;
      shopId: string;
      role: ShopRouteRole;
      /** An admin owner/support viewing this shop read-only (P2-12): the shop came from their view row. */
      viewAs?: true;
    }
  | { kind: "allow"; principal: Principal; role: AdminRouteRole }
  | { kind: "redirect"; to: string }
  /** The admin's view of `shopId` ran out (30 minutes): the gate ends it, audited, and goes back to the shop. */
  | { kind: "view-ended"; shopId: string }
  | { kind: "forbidden" };

/** Admin roles that may view a shop as admin (P2-12 plan §1). */
export const VIEW_AS_ROLES = ["owner", "support"] as const;

/**
 * What a view-as page shows, for its audit row (P2-12 plan §3 [12]): `/dashboard/customers/…` → `customers`, also when
 * the address is percent-encoded (the router decodes it, so `/dashboard/%63ustomers` shows the same page).
 */
export function viewAsEntity(path: string): string {
  const [, , raw = ""] = path.split("/");
  let section = raw;
  try {
    section = decodeURIComponent(raw);
  } catch {
    // Not an encoded text: the name check below decides.
  }
  return section && /^[a-z-]{1,40}$/.test(section) ? section : "dashboard";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The shop a request acts on: the cookie's shop when it is one of the principal's **active** memberships
 * (never authority by itself), else the first membership in a fixed order (owner before staff, then shop
 * id), else null.
 */
export function pickActiveShop(
  shopRoles: Principal["shopRoles"],
  cookie: string | undefined,
): string | null {
  if (cookie !== undefined && UUID.test(cookie)) {
    const hit = shopRoles.find((r) => r.shopId === cookie.toLowerCase());
    if (hit) return hit.shopId;
  }
  const ordered = [...shopRoles].sort(
    (a, b) =>
      Number(b.role === "owner") - Number(a.role === "owner") ||
      (a.shopId < b.shopId ? -1 : a.shopId > b.shopId ? 1 : 0),
  );
  return ordered[0]?.shopId ?? null;
}

const signIn = (base: "/sign-in" | "/staff/sign-in", path: string): string =>
  `${base}?returnTo=${encodeURIComponent(safeReturnTo(path))}`;

function fromDenied(d: Exclude<Decision<unknown>, { ok: true }>, path: string): RouteGateDecision {
  switch (d.reason) {
    case "mfa_required":
      return { kind: "redirect", to: "/staff/security" };
    // P5-07 (plan row 6): an admin owner without a passkey reaches only the enrolment page.
    case "passkey_required":
      return { kind: "redirect", to: PASSKEY_ENROL_PATH };
    case "unauthenticated":
    case "session_expired":
      return { kind: "redirect", to: signIn("/staff/sign-in", path) };
    case "forbidden":
    case "over_limit":
      return { kind: "forbidden" };
  }
}

export function decideRouteGate(input: {
  route: PortalRoute;
  principal: Principal | null;
  /** Raw active-shop cookie value, if any. */
  shopCookie: string | undefined;
  now: Date;
  allowlist: AdminAllowlist | null;
  /**
   * The admin's open view of a shop, from this auth session (P2-12 step C), or null. Looked up only for an admin
   * with no shop membership; the shop id comes from that row alone, never the active-shop cookie [3].
   */
  viewAs?: { shopId: string; expired: boolean } | null;
  /** W3: production is private (`siteIsPrivate`), so its public pages open for signed-in people only. */
  sitePrivate: boolean;
}): RouteGateDecision {
  const { route, principal: p, now } = input;
  switch (route.portal) {
    case "customer":
      if (route.access === "public") {
        if (!p && input.sitePrivate)
          return { kind: "redirect", to: notOpenPath(returnPathOf(route)) };
        return { kind: "allow", principal: p };
      }
      if (!p) return { kind: "redirect", to: signIn("/sign-in", returnPathOf(route)) };
      return { kind: "allow", principal: p };
    case "shop": {
      if (!p) return { kind: "redirect", to: signIn("/staff/sign-in", returnPathOf(route)) };
      if (input.viewAs && p.shopRoles.length === 0) {
        // Every request re-checks the admin (allowlist, MFA, 2 h cap, role) before the view counts [3].
        const a = decideAdminRole(p, VIEW_AS_ROLES, now, input.allowlist);
        if (!a.ok) return fromDenied(a, returnPathOf(route));
        if (input.viewAs.expired) return { kind: "view-ended", shopId: input.viewAs.shopId };
        // Read-only owner view: every dashboard page, no action (actions check memberships only).
        return {
          kind: "allow",
          principal: p,
          shopId: input.viewAs.shopId,
          role: "owner",
          viewAs: true,
        };
      }
      const shopId = pickActiveShop(p.shopRoles, input.shopCookie);
      if (shopId === null) return { kind: "forbidden" };
      const d = decideShopRole(p, shopId, route.roles, now);
      if (!d.ok) return fromDenied(d, returnPathOf(route));
      return { kind: "allow", principal: p, shopId, role: d.value.role };
    }
    case "admin": {
      if (!p) return { kind: "redirect", to: signIn("/staff/sign-in", returnPathOf(route)) };
      const d = decideAdminRole(p, route.roles, now, input.allowlist);
      if (!d.ok) return fromDenied(d, returnPathOf(route));
      return { kind: "allow", principal: p, role: d.value.role };
    }
  }
}

/**
 * Where the 403 page sends a signed-in user: their first portal (admin, shop, then the wallet) whose gate doesn't
 * refuse them, so the way on is never another 403 (an admin away from the allowed addresses). A portal that asks for
 * a step first (sign in again, set up an authenticator) still counts. A link only: the target's gate decides.
 */
export function reachableHome(
  input: Omit<Parameters<typeof decideRouteGate>[0], "route" | "principal" | "viewAs"> & {
    principal: Principal;
  },
): string {
  const { principal: p } = input;
  const portals: Portal[] = [
    ...(p.adminRole ? (["admin"] as const) : []),
    ...(p.shopRoles.length > 0 ? (["shop"] as const) : []),
  ];
  const open = portals.find((portal) => {
    const route = routeByPath(PORTAL_ROOT[portal]);
    return route !== undefined && decideRouteGate({ ...input, route }).kind !== "forbidden";
  });
  return PORTAL_ROOT[open ?? "customer"];
}

/**
 * The route a portal's group layout gates (P0-12). The proxy forwards the request path as `x-pathname`
 * (overwriting any client value); the layout gates the **table route** that path belongs to, so a deny lands
 * above the loading boundary as a real 403 / 307, and the path used (incl. `returnTo`) is the table's literal,
 * never the header's text. No path (what the router fetches, see `gatePortalLayout`) or a path outside this portal falls
 * back to the portal root (every role of the portal) for shop and admin, and to no layout gate for the
 * customer portal, whose public pages share the layout. The page gate is the control in every case.
 */
export function layoutRoute(portal: Portal, pathname: string | null): PortalRoute | null {
  // An exact table path first (incl. pages hidden from the nav), else the nav item it belongs to.
  const path = pathname && pathname.length > 1 ? trimTrailingSlashes(pathname) : pathname;
  const hit = path ? (routeByPath(path) ?? activeRoute(path)) : null;
  if (hit?.portal === portal) return hit;
  if (portal === "customer") return null;
  return routeByPath(PORTAL_ROOT[portal]) ?? null;
}
