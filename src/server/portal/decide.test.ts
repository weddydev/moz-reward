import { describe, expect, it } from "vitest";
import { ADMIN_ROUTES, CUSTOMER_ROUTES, routeByPath, SHOP_ROUTES } from "@/features/portal/routes";
import {
  ADMIN_SESSION_MAX_MS,
  type Principal,
  STAFF_SESSION_MAX_MS,
} from "@/server/authz/policies";
import { parseAdminAllowlist } from "@/server/security/admin-allowlist";
import {
  decideRouteGate,
  layoutRoute,
  pickActiveShop,
  reachableHome,
  viewAsEntity,
} from "./decide";

const NOW = new Date("2026-11-12T12:00:00Z");
const SHOP_A = "0b8a9c2e-1d3f-4a5b-8c6d-7e8f9a0b1c2d";
const SHOP_B = "1c9b0d3f-2e4a-4b6c-9d7e-8f9a0b1c2d3e";

const principal = (over: Partial<Principal> = {}): Principal => ({
  userId: "u1",
  mfaVerified: true,
  sessionCreatedAt: new Date(NOW.getTime() - 60_000),
  shopRoles: [],
  adminRole: null,
  hasPasskey: true,
  clientIp: "203.0.113.7",
  ...over,
});
const staffOf = (shopId: string) => ({ shopId, role: "staff" as const, perAwardLimit: 50 });
const ownerOf = (shopId: string) => ({ shopId, role: "owner" as const, perAwardLimit: null });

const route = (path: string) => {
  const r = routeByPath(path);
  if (!r) throw new Error(`no route ${path}`);
  return r;
};
const decide = (
  path: string,
  p: Principal | null,
  opts: {
    shopCookie?: string;
    allowlist?: string;
    viewAs?: { shopId: string; expired: boolean } | null;
    sitePrivate?: boolean;
  } = {},
) => {
  const parsed = parseAdminAllowlist(opts.allowlist);
  if (!parsed.ok) throw new Error(parsed.error);
  return decideRouteGate({
    route: route(path),
    principal: p,
    shopCookie: opts.shopCookie,
    now: NOW,
    allowlist: parsed.list,
    viewAs: opts.viewAs ?? null,
    sitePrivate: opts.sitePrivate ?? false,
  });
};

describe("[P0-12] pickActiveShop", () => {
  it("keeps a cookie that names one of the principal's shops", () => {
    expect(pickActiveShop([staffOf(SHOP_A), ownerOf(SHOP_B)], SHOP_A)).toBe(SHOP_A);
  });
  it("ignores a cookie for a shop the user was removed from (falls back)", () => {
    expect(pickActiveShop([staffOf(SHOP_B)], SHOP_A)).toBe(SHOP_B);
  });
  it("ignores a malformed cookie", () => {
    expect(pickActiveShop([staffOf(SHOP_A)], "x'; DROP")).toBe(SHOP_A);
  });
  it("without a usable cookie: owner memberships first, then by shop id (fixed order)", () => {
    expect(pickActiveShop([staffOf(SHOP_A), ownerOf(SHOP_B)], undefined)).toBe(SHOP_B);
    expect(pickActiveShop([staffOf(SHOP_B), staffOf(SHOP_A)], undefined)).toBe(SHOP_A);
  });
  it("zero memberships → null", () => {
    expect(pickActiveShop([], SHOP_A)).toBeNull();
  });
});

describe("[P0-12] decideRouteGate: customer routes", () => {
  it("public routes (/offers, /market) open for visitors and signed-in users", () => {
    for (const path of ["/offers", "/market"]) {
      expect(decide(path, null)).toEqual({ kind: "allow", principal: null });
      expect(decide(path, principal())).toMatchObject({ kind: "allow" });
    }
  });
  it("[P5-14] W3: while the site is private every public route sends a visitor to /not-open, anyone signed in stays", () => {
    const open = CUSTOMER_ROUTES.filter((c) => c.access === "public");
    expect(open.length).toBeGreaterThanOrEqual(5);
    for (const r of open) {
      const back = r.path.includes("[") ? "/wallet" : r.path;
      expect(decide(r.path, null, { sitePrivate: true })).toEqual({
        kind: "redirect",
        to: `/not-open?returnTo=${encodeURIComponent(back)}`,
      });
      expect(decide(r.path, principal(), { sitePrivate: true })).toMatchObject({ kind: "allow" });
    }
    // The other routes ask for their own sign-in, as always.
    expect(decide("/wallet", null, { sitePrivate: true })).toEqual(decide("/wallet", null));
    expect(decide("/dashboard", null, { sitePrivate: true })).toEqual(decide("/dashboard", null));
  });
  it("signed-in routes redirect a visitor to /sign-in with this page as returnTo", () => {
    for (const r of CUSTOMER_ROUTES.filter(
      (c) => c.access === "signed-in" && !c.path.includes("["),
    )) {
      expect(decide(r.path, null)).toEqual({
        kind: "redirect",
        to: `/sign-in?returnTo=${encodeURIComponent(r.path)}`,
      });
    }
  });
  it("[P1-04] a dynamic route (/shops/[id]) returns to the portal root, never to its pattern", () => {
    expect(decide("/shops/[id]", null)).toEqual({
      kind: "redirect",
      to: `/sign-in?returnTo=${encodeURIComponent("/wallet")}`,
    });
  });
  it("any signed-in user may open them, MFA or not (customers have no second factor)", () => {
    const p = principal({ mfaVerified: false });
    expect(decide("/wallet", p)).toEqual({ kind: "allow", principal: p });
  });
});

describe("[P0-12] decideRouteGate: shop routes", () => {
  it("[P2-03] a dynamic route (/dashboard/customers/[id]) returns to the portal root, never to its pattern", () => {
    expect(decide("/dashboard/customers/[id]", null)).toEqual({
      kind: "redirect",
      to: `/staff/sign-in?returnTo=${encodeURIComponent("/dashboard")}`,
    });
  });
  it("signed out → /staff/sign-in?returnTo, never 403", () => {
    for (const r of SHOP_ROUTES.filter((x) => !x.path.includes("["))) {
      expect(decide(r.path, null)).toEqual({
        kind: "redirect",
        to: `/staff/sign-in?returnTo=${encodeURIComponent(r.path)}`,
      });
    }
  });
  it("zero shop memberships (a customer) → 403", () => {
    expect(decide("/dashboard", principal())).toEqual({ kind: "forbidden" });
  });
  it("member without TOTP → /staff/security (C-01)", () => {
    expect(
      decide("/dashboard", principal({ mfaVerified: false, shopRoles: [staffOf(SHOP_A)] })),
    ).toEqual({ kind: "redirect", to: "/staff/security" });
  });
  it("session older than 12 h → /staff/sign-in?returnTo (C-01, stale)", () => {
    const p = principal({
      shopRoles: [ownerOf(SHOP_A)],
      sessionCreatedAt: new Date(NOW.getTime() - STAFF_SESSION_MAX_MS - 1),
    });
    expect(decide("/dashboard/settings", p)).toEqual({
      kind: "redirect",
      to: `/staff/sign-in?returnTo=${encodeURIComponent("/dashboard/settings")}`,
    });
  });
  it("staff may open shared items but not owner-only ones (Staff, Settings)", () => {
    const p = principal({ shopRoles: [staffOf(SHOP_A)] });
    expect(decide("/dashboard/requests", p)).toEqual({
      kind: "allow",
      principal: p,
      shopId: SHOP_A,
      role: "staff",
    });
    expect(decide("/dashboard/staff", p)).toEqual({ kind: "forbidden" });
    expect(decide("/dashboard/settings", p)).toEqual({ kind: "forbidden" });
  });
  it("a member without TOTP on an item their role can't open gets 403, not the enrolment path", () => {
    const p = principal({ mfaVerified: false, shopRoles: [staffOf(SHOP_A)] });
    expect(decide("/dashboard/settings", p)).toEqual({ kind: "forbidden" });
  });
  it("the active shop decides: staff here, owner elsewhere → owner items are 403 until they switch", () => {
    const p = principal({ shopRoles: [staffOf(SHOP_A), ownerOf(SHOP_B)] });
    expect(decide("/dashboard/settings", p, { shopCookie: SHOP_A })).toEqual({ kind: "forbidden" });
    expect(decide("/dashboard/settings", p, { shopCookie: SHOP_B })).toMatchObject({
      kind: "allow",
      shopId: SHOP_B,
      role: "owner",
    });
  });
  it("a cookie naming another user's shop grants nothing (falls back to an own shop)", () => {
    const p = principal({ shopRoles: [staffOf(SHOP_A)] });
    expect(decide("/dashboard", p, { shopCookie: SHOP_B })).toMatchObject({
      kind: "allow",
      shopId: SHOP_A,
    });
  });
  it("an admin with no shop membership gets 403 on the shop portal", () => {
    expect(decide("/dashboard", principal({ adminRole: "owner" }))).toEqual({ kind: "forbidden" });
  });
});

describe("[P2-12] decideRouteGate: an admin's read-only view of a shop", () => {
  const view = { shopId: SHOP_A, expired: false };
  const admin = (
    role: "owner" | "support" | "moderator" | "finance",
    over: Partial<Principal> = {},
  ) => principal({ adminRole: role, ...over });

  it("an admin owner or support with an open view opens every shop route on the view's shop, read-only", () => {
    for (const role of ["owner", "support"] as const) {
      for (const r of SHOP_ROUTES) {
        expect(decide(r.path, admin(role), { viewAs: view }), `${r.path} as ${role}`).toEqual({
          kind: "allow",
          principal: admin(role),
          shopId: SHOP_A,
          role: "owner",
          viewAs: true,
        });
      }
    }
  });

  it("the shop comes from the view alone, never the active-shop cookie [3]", () => {
    const d = decide("/dashboard", admin("owner"), { viewAs: view, shopCookie: SHOP_B });
    expect(d).toMatchObject({ kind: "allow", shopId: SHOP_A, viewAs: true });
  });

  it("every request re-checks the admin: no MFA → /staff/security, past 2 h → sign in, off-list → 403", () => {
    expect(decide("/dashboard", admin("owner", { mfaVerified: false }), { viewAs: view })).toEqual({
      kind: "redirect",
      to: "/staff/security",
    });
    const stale = admin("owner", {
      sessionCreatedAt: new Date(NOW.getTime() - ADMIN_SESSION_MAX_MS - 60_000),
    });
    expect(decide("/dashboard", stale, { viewAs: view })).toEqual({
      kind: "redirect",
      to: `/staff/sign-in?returnTo=${encodeURIComponent("/dashboard")}`,
    });
    expect(
      decide("/dashboard", admin("owner", { clientIp: "198.51.100.7" }), {
        viewAs: view,
        allowlist: "203.0.113.0/24",
      }),
    ).toEqual({ kind: "forbidden" });
  });

  it("a moderator or finance admin with a view row (stale role) is refused", () => {
    for (const role of ["moderator", "finance"] as const) {
      expect(decide("/dashboard", admin(role), { viewAs: view })).toEqual({ kind: "forbidden" });
    }
  });

  it("an expired view ends: back to the shop's admin page, before any read", () => {
    expect(
      decide("/dashboard/customers", admin("support"), { viewAs: { ...view, expired: true } }),
    ).toEqual({
      kind: "view-ended",
      shopId: SHOP_A,
    });
    // The admin checks still come first: a stale session signs in again rather than ending the view.
    expect(
      decide("/dashboard", admin("owner", { mfaVerified: false }), {
        viewAs: { ...view, expired: true },
      }),
    ).toEqual({ kind: "redirect", to: "/staff/security" });
  });

  it("a principal with a shop membership is never treated as viewing: their own team rules apply [10]", () => {
    const both = admin("owner", { shopRoles: [staffOf(SHOP_B)] });
    expect(decide("/dashboard", both, { viewAs: view })).toEqual({
      kind: "allow",
      principal: both,
      shopId: SHOP_B,
      role: "staff",
    });
  });

  it("customer and admin routes ignore a view", () => {
    expect(decide("/admin", admin("support"), { viewAs: view })).toMatchObject({
      kind: "allow",
      role: "support",
    });
    expect(decide("/wallet", admin("owner"), { viewAs: view })).toMatchObject({ kind: "allow" });
  });
});

describe("[P2-12] viewAsEntity: what a viewed page shows, for its audit row", () => {
  it("names the dashboard section, or `dashboard` for the root and anything unexpected", () => {
    expect(viewAsEntity("/dashboard")).toBe("dashboard");
    expect(viewAsEntity("/dashboard/customers")).toBe("customers");
    expect(viewAsEntity("/dashboard/customers/abc-123")).toBe("customers");
    expect(viewAsEntity("/dashboard/print-kit")).toBe("print-kit");
    expect(viewAsEntity("/dashboard/Customers")).toBe("dashboard");
    expect(viewAsEntity(`/dashboard/${"a".repeat(41)}`)).toBe("dashboard");
    expect(viewAsEntity("/dashboard/x%27;drop")).toBe("dashboard");
    expect(viewAsEntity("")).toBe("dashboard");
    // [P5-14] The router decodes an encoded address, so its audit row names the page that was shown.
    expect(viewAsEntity("/dashboard/%63ustomers/abc-123")).toBe("customers");
    expect(viewAsEntity("/dashboard/customers%2Fabc")).toBe("dashboard");
    expect(viewAsEntity("/dashboard/%E0%A4%A")).toBe("dashboard");
  });
});

describe("[P0-12] decideRouteGate: admin routes", () => {
  it("[P2-09] a dynamic route (/admin/applications/[id]) returns to the portal root, never to its pattern", () => {
    expect(decide("/admin/applications/[id]", null)).toEqual({
      kind: "redirect",
      to: `/staff/sign-in?returnTo=${encodeURIComponent("/admin")}`,
    });
  });
  it("signed out → /staff/sign-in?returnTo", () => {
    for (const r of ADMIN_ROUTES.filter((x) => !x.path.includes("["))) {
      expect(decide(r.path, null)).toEqual({
        kind: "redirect",
        to: `/staff/sign-in?returnTo=${encodeURIComponent(r.path)}`,
      });
    }
  });
  it("each admin route allows exactly the roles in the table", () => {
    for (const r of ADMIN_ROUTES) {
      for (const role of ["owner", "support", "moderator", "finance"] as const) {
        const d = decide(r.path, principal({ adminRole: role }));
        expect(d.kind, `${r.path} as ${role}`).toBe(
          (r.roles as readonly string[]).includes(role) ? "allow" : "forbidden",
        );
      }
    }
  });
  it("shop staff and customers get 403", () => {
    expect(decide("/admin", principal({ shopRoles: [ownerOf(SHOP_A)] }))).toEqual({
      kind: "forbidden",
    });
    expect(decide("/admin", principal())).toEqual({ kind: "forbidden" });
  });
  it("admin without TOTP → /staff/security; past 2 h → sign in again", () => {
    expect(decide("/admin", principal({ adminRole: "owner", mfaVerified: false }))).toEqual({
      kind: "redirect",
      to: "/staff/security",
    });
    const stale = principal({
      adminRole: "owner",
      sessionCreatedAt: new Date(NOW.getTime() - ADMIN_SESSION_MAX_MS - 1),
    });
    expect(decide("/admin/audit", stale)).toEqual({
      kind: "redirect",
      to: `/staff/sign-in?returnTo=${encodeURIComponent("/admin/audit")}`,
    });
  });
  it("C-24: with an allowlist, an off-list address gets 403 (even without TOTP) and an on-list one passes", () => {
    const allowlist = "198.51.100.0/24";
    expect(decide("/admin", principal({ adminRole: "owner" }), { allowlist })).toEqual({
      kind: "forbidden",
    });
    expect(
      decide("/admin", principal({ adminRole: "owner", mfaVerified: false }), { allowlist }),
    ).toEqual({ kind: "forbidden" });
    expect(
      decide("/admin", principal({ adminRole: "owner", clientIp: "::ffff:198.51.100.9" }), {
        allowlist,
      }),
    ).toMatchObject({ kind: "allow", role: "owner" });
    expect(
      decide("/admin", principal({ adminRole: "owner", clientIp: "unknown" }), { allowlist }),
    ).toEqual({ kind: "forbidden" });
  });
});
describe("[P5-14] reachableHome: the 403 page's way on never leads to another 403", () => {
  const home = (p: Principal, opts: { shopCookie?: string; allowlist?: string } = {}) => {
    const parsed = parseAdminAllowlist(opts.allowlist);
    if (!parsed.ok) throw new Error(parsed.error);
    return reachableHome({
      principal: p,
      shopCookie: opts.shopCookie,
      now: NOW,
      allowlist: parsed.list,
      sitePrivate: false,
    });
  };

  it("is the default portal when that portal lets them in", () => {
    expect(home(principal({ adminRole: "moderator" }))).toBe("/admin");
    expect(home(principal({ shopRoles: [staffOf(SHOP_A)] }))).toBe("/dashboard");
    expect(home(principal())).toBe("/wallet");
  });
  it("an off-list admin goes to the wallet, or to their shop when they work in one", () => {
    const offList = { allowlist: "198.51.100.0/24" };
    expect(home(principal({ adminRole: "owner" }), offList)).toBe("/wallet");
    expect(home(principal({ adminRole: "owner", shopRoles: [ownerOf(SHOP_A)] }), offList)).toBe(
      "/dashboard",
    );
  });
  it("a portal that only asks for a step first (sign in again, authenticator) is still home", () => {
    expect(home(principal({ adminRole: "support", mfaVerified: false }))).toBe("/admin");
    expect(
      home(
        principal({
          shopRoles: [staffOf(SHOP_A)],
          sessionCreatedAt: new Date(NOW.getTime() - STAFF_SESSION_MAX_MS - 1),
        }),
      ),
    ).toBe("/dashboard");
  });
});

describe("[P0-12] layoutRoute", () => {
  it("gates the table route the path belongs to (deeper paths → their parent item)", () => {
    expect(layoutRoute("shop", "/dashboard/settings")?.path).toBe("/dashboard/settings");
    // A page hidden from the nav is still gated as itself (its returnTo is its own path).
    expect(layoutRoute("customer", "/me/security")?.path).toBe("/me/security");
    expect(layoutRoute("customer", "/me/security/")?.path).toBe("/me/security");
    expect(layoutRoute("shop", "/dashboard/customers/42")?.path).toBe("/dashboard/customers");
    expect(layoutRoute("admin", "/admin/system")?.path).toBe("/admin/system");
  });
  it("missing header, unknown path or another portal's path → the portal root", () => {
    expect(layoutRoute("shop", null)?.path).toBe("/dashboard");
    expect(layoutRoute("shop", "/dashboard/nope")?.path).toBe("/dashboard");
    expect(layoutRoute("admin", "/dashboard/settings")?.path).toBe("/admin");
  });
  it("customer layout: its own routes, else no layout gate (public pages share it)", () => {
    expect(layoutRoute("customer", "/wallet")?.path).toBe("/wallet");
    expect(layoutRoute("customer", "/offers")?.path).toBe("/offers");
    expect(layoutRoute("customer", null)).toBeNull();
    expect(layoutRoute("customer", "/admin")).toBeNull();
  });
  it("the returnTo of a layout deny is the table path, never the raw header", () => {
    const r = layoutRoute("shop", "/dashboard/customers/%2F%2Fevil.example");
    expect(r?.path).toBe("/dashboard/customers");
  });
});
