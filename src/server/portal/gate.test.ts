import { FLIGHT_HEADERS } from "next/dist/client/components/app-router-headers";
import { adapter } from "next/dist/server/web/adapter";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PORTAL_ROOT, PORTAL_ROUTES, routeByPath } from "@/features/portal/routes";
import { config, proxy } from "@/proxy";
import type { Principal } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { lookupViewSession } from "@/server/authz/view-as";
import { type OpenViewSession, recordViewAsPageView } from "@/server/repos/view-as";
import { isEnabled } from "@/server/services/flags";
import { gateMarketplaceLayout, gatePortalLayout, gateShopRoute } from "./gate";

/** The gates behind the real proxy: a request passes its matcher and Next's own adapter before a page reads it. */

const seen = await vi.hoisted(async () => {
  // Next's adapter takes this global from its own server start-up.
  const { AsyncLocalStorage } = await import("node:async_hooks");
  Object.assign(globalThis, { AsyncLocalStorage });
  return { headers: new Headers() };
});

vi.mock("next/headers", () => ({
  // As Next does (request-store.js `getHeaders`): the router's own headers are never readable in a page or layout.
  headers: () => {
    const readable = new Headers(seen.headers);
    for (const name of FLIGHT_HEADERS) readable.delete(name);
    return Promise.resolve(readable);
  },
  cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("@/server/authz/principal", () => ({ currentPrincipal: vi.fn() }));
vi.mock("@/server/authz/view-as", async (original) => ({
  ...(await original<object>()),
  lookupViewSession: vi.fn(),
}));
vi.mock("@/server/services/flags", () => ({ isEnabled: vi.fn(() => Promise.resolve(true)) }));
vi.mock("@/server/repos/view-as", () => ({
  recordViewAsPageView: vi.fn(() => Promise.resolve()),
}));

const SHOP = "0b8a9c2e-1d3f-4a5b-8c6d-7e8f9a0b1c2d";
const CUSTOMER_ID = "1c9b0d3f-2e4a-4b6c-9d7e-8f9a0b1c2d3e";
const REAL = `/dashboard/customers/${CUSTOMER_ID}`;

const person = (over: Partial<Principal> = {}): Principal => ({
  userId: "2d0c1e4a-3f5b-4c7d-8e8f-9a0b1c2d3e4f",
  sessionId: "3e1d2f5b-4a6c-4d8e-9f9a-0b1c2d3e4f5a",
  mfaVerified: true,
  sessionCreatedAt: new Date(),
  shopRoles: [],
  adminRole: null,
  hasPasskey: true,
  clientIp: "203.0.113.7",
  ...over,
});
const admin = person({ adminRole: "support" });
const inShop = (role: "owner" | "staff") =>
  person({ shopRoles: [{ shopId: SHOP, role, perAwardLimit: null }] });
const view = {
  id: "4f2e3a6c-5b7d-4e9f-8a0b-1c2d3e4f5a6b",
  shopId: SHOP,
  shopName: "Kaffa",
  expired: false,
} as unknown as OpenViewSession;

/** What the app's `headers()` holds once a request went through (or past) the proxy. */
async function arrive(path: string, sent: Record<string, string>): Promise<Headers> {
  seen.headers = new Headers(sent);
  if (!matches({ config, url: path, headers: sent })) return new Headers();
  const { response } = await adapter({
    handler: proxy,
    page: "/proxy",
    request: {
      url: `http://localhost:3000${path}`,
      method: "GET",
      headers: sent,
      nextConfig: {},
      signal: new AbortController().signal,
    },
  });
  const forwarded = new Headers();
  for (const name of response.headers.get("x-middleware-override-headers")?.split(",") ?? []) {
    const value = response.headers.get(`x-middleware-request-${name}`);
    if (value !== null) forwarded.set(name, value);
  }
  seen.headers = forwarded;
  return response.headers;
}

const as = (p: Principal | null, open: OpenViewSession | null = null) => {
  vi.mocked(currentPrincipal).mockResolvedValue(p);
  vi.mocked(lookupViewSession).mockResolvedValue(open);
};
const rolesOf = (path: string): readonly string[] => {
  const route = routeByPath(path);
  return route && "roles" in route ? route.roles : [];
};
const answer = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => "open",
    (e: unknown) => (e instanceof Error ? e.message : "?"),
  );

const FETCH = { rsc: "1", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
/** What the router fetches itself: its answer's layout may be kept for the portal's other pages. */
const ROUTER: [string, Record<string, string>][] = [
  ["prefetch", { ...FETCH, "next-router-prefetch": "1" }],
  [
    "segment prefetch",
    { ...FETCH, "next-router-prefetch": "1", "next-router-segment-prefetch": "/_tree" },
  ],
  ["navigation", FETCH],
];
/** Whole pages, each with a layout of its own. */
const DOCUMENTS: [string, Record<string, string>][] = [
  ["a page load", { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }],
  [
    "a page load through our service worker",
    { "sec-fetch-mode": "navigate", "sec-fetch-dest": "empty" },
  ],
  ["a browser without fetch metadata", {}],
  ["the browser's own prefetch", { purpose: "prefetch", "sec-fetch-mode": "navigate" }],
];
const PREFETCHES = [...ROUTER.slice(0, 2), ...DOCUMENTS.slice(3)];

beforeEach(() => {
  vi.mocked(recordViewAsPageView).mockClear();
  vi.mocked(isEnabled).mockResolvedValue(true);
});

describe("[P5-14] the gates on prefetch requests", () => {
  it.each(PREFETCHES)(
    "[P5-14] a view-as page is recorded under its own path, whatever path the request names (%s)",
    async (_, sent) => {
      as(admin, view);
      await arrive(REAL, { ...sent, "x-pathname": "/dashboard/offers" });
      await gateShopRoute("/dashboard/customers");
      expect(recordViewAsPageView).toHaveBeenCalledTimes(1);
      expect(vi.mocked(recordViewAsPageView).mock.calls[0]?.[2]).toEqual({
        path: REAL,
        entity: "customers",
      });
    },
  );

  it.each(ROUTER)(
    "[P5-14] under a view the layout of a router %s records nothing; the page records its real path",
    async (_, sent) => {
      as(admin, view);
      await arrive(REAL, sent);
      expect(await answer(gatePortalLayout("shop"))).toBe("open");
      expect(recordViewAsPageView).not.toHaveBeenCalled();
      await gateShopRoute("/dashboard/customers");
      expect(vi.mocked(recordViewAsPageView).mock.calls.map((c) => c[2])).toEqual([
        { path: REAL, entity: "customers" },
      ]);
    },
  );

  it.each(DOCUMENTS)("[P5-14] under a view the layout itself records %s", async (_, sent) => {
    as(admin, view);
    await arrive(REAL, sent);
    await gatePortalLayout("shop");
    expect(vi.mocked(recordViewAsPageView).mock.calls.map((c) => c[2])).toEqual([
      { path: REAL, entity: "customers" },
    ]);
  });

  // The router keeps a fetched layout for every page under it, so it answers for the portal, never for one page.
  describe.each(ROUTER)("[P5-14] the layout on a router %s", (_, sent) => {
    it.each([
      ["shop", "/dashboard/settings", inShop("owner"), "open"],
      ["shop", "/dashboard/settings", inShop("staff"), "open"],
      ["shop", "/dashboard/settings", person(), "forbidden"],
      ["shop", "/dashboard/settings", null, "redirect /staff/sign-in?returnTo=%2Fdashboard"],
      ["admin", "/admin/system", admin, "open"],
      ["admin", "/admin/system", inShop("owner"), "forbidden"],
      ["customer", "/me", person(), "open"],
      ["customer", "/me", null, "open"],
      ["customer", "/offers", null, "open"],
    ] as const)(
      "[P5-14] %s, %s: answers for the whole portal (case %#)",
      async (portal, path, principal, expected) => {
        as(principal);
        await arrive(path, sent);
        expect(await answer(gatePortalLayout(portal))).toBe(expected);
      },
    );

    it("[P5-14] leaves a closed Market page to the page's own check", async () => {
      vi.mocked(isEnabled).mockResolvedValue(false);
      await arrive("/market/mine", sent);
      expect(await gateMarketplaceLayout()).toBe(false);
    });
  });

  it.each(DOCUMENTS)("[P5-14] the layout answers for the exact page on %s", async (_, sent) => {
    as(inShop("staff"));
    await arrive("/dashboard/settings", sent);
    expect(await answer(gatePortalLayout("shop"))).toBe("forbidden");
    as(null);
    await arrive("/me", sent);
    expect(await answer(gatePortalLayout("customer"))).toMatch(/^redirect \/sign-in/);
    vi.mocked(isEnabled).mockResolvedValue(false);
    await arrive("/market/mine", sent);
    expect(await answer(gateMarketplaceLayout())).toBe("not found");
  });

  it("[P5-14] whoever may open one page of a team portal may open its root, so the root never shuts one out", () => {
    for (const portal of ["shop", "admin"] as const) {
      const root: readonly string[] = rolesOf(PORTAL_ROOT[portal]);
      for (const r of PORTAL_ROUTES)
        if (r.portal === portal)
          expect(root, r.path).toEqual(expect.arrayContaining([...rolesOf(r.path)]));
    }
  });

  it("[P5-14] the page's own gate refuses a prefetch exactly as it refuses a visit", async () => {
    as(inShop("staff"));
    for (const [, sent] of [...ROUTER, ...DOCUMENTS]) {
      await arrive("/dashboard/settings", { ...sent, "x-pathname": "/dashboard" });
      expect(await answer(gateShopRoute("/dashboard/settings")), JSON.stringify(sent)).toBe(
        "forbidden",
      );
    }
  });

  it.each(PREFETCHES)(
    "[P5-14] the answer carries the page's security headers (%s)",
    async (_, sent) => {
      const h = await arrive("/dashboard", sent);
      expect(h.get("content-security-policy")).toContain("'nonce-");
      expect(h.get("cache-control")).toBe("private, no-store");
      expect(h.get("x-content-type-options")).toBe("nosniff");
      expect(h.get("strict-transport-security")).toBeTruthy();
      expect(h.get("x-request-id")).toBeTruthy();
    },
  );
});
