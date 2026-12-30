import { adapter } from "next/dist/server/web/adapter";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "@/proxy";
import type { Principal } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { lookupViewSession } from "@/server/authz/view-as";
import { type OpenViewSession, recordViewAsPageView } from "@/server/repos/view-as";
import { gatePortalLayout, gateShopRoute } from "./gate";

/** The gates behind the real proxy: a request passes its matcher and Next's own adapter before a page reads it. */

const seen = await vi.hoisted(async () => {
  // Next's adapter takes this global from its own server start-up.
  const { AsyncLocalStorage } = await import("node:async_hooks");
  Object.assign(globalThis, { AsyncLocalStorage });
  return { headers: new Headers() };
});

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(seen.headers),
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
const answer = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => "open",
    (e: unknown) => (e instanceof Error ? e.message : "?"),
  );

const PREFETCHES: [string, Record<string, string>][] = [
  ["purpose", { purpose: "prefetch" }],
  ["router", { "next-router-prefetch": "1", rsc: "1" }],
  ["router, a document", { "next-router-prefetch": "1" }],
];

beforeEach(() => {
  vi.mocked(recordViewAsPageView).mockClear();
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

  it("[P5-14] a router prefetch still reaches the gate as one: its layout records no page view", async () => {
    as(admin, view);
    await arrive(REAL, { "next-router-prefetch": "1", rsc: "1" });
    expect(seen.headers.get("next-router-prefetch")).toBe("1");
    expect(await answer(gatePortalLayout("shop"))).toBe("open");
    expect(recordViewAsPageView).not.toHaveBeenCalled();
    // The same request as a real navigation is recorded by its layout.
    await arrive(REAL, { rsc: "1" });
    await gatePortalLayout("shop");
    expect(recordViewAsPageView).toHaveBeenCalledTimes(1);
  });

  // The router keeps a prefetched layout for every page under it, so it answers for the portal, never for one page.
  it.each([
    ["shop", "/dashboard/settings", inShop("owner"), "open"],
    ["shop", "/dashboard/settings", inShop("staff"), "open"],
    ["shop", "/dashboard/settings", person(), "forbidden"],
    ["admin", "/admin/system", admin, "open"],
    ["admin", "/admin/system", inShop("owner"), "forbidden"],
    ["customer", "/me", person(), "open"],
    ["customer", "/me", null, "open"],
    ["customer", "/offers", null, "open"],
  ] as const)(
    "[P5-14] the %s layout on a router prefetch of %s answers for the whole portal (case %#)",
    async (portal, path, principal, expected) => {
      as(principal);
      await arrive(path, { "next-router-prefetch": "1", rsc: "1" });
      expect(await answer(gatePortalLayout(portal))).toBe(expected);
    },
  );

  it("[P5-14] the page's own gate refuses a prefetch exactly as it refuses a visit", async () => {
    as(inShop("staff"));
    for (const sent of [{}, ...PREFETCHES.map(([, h]) => h)]) {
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
