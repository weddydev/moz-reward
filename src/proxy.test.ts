import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubDeployedEnv } from "../tests/support/deployed-env";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function run(
  path: string,
  headers: Record<string, string> = {},
): Promise<{ res: Response; forwarded: (name: string) => string | null }> {
  const { proxy } = await import("./proxy");
  const res = await proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
  // NextResponse.next({ request: { headers } }) forwards overridden request headers this way.
  const forwarded = (name: string): string | null =>
    res.headers.get(`x-middleware-request-${name}`);
  return { res, forwarded };
}

describe("[P0-05] proxy: CSP nonce, security headers, request id, /dev gate", () => {
  it("sets every SECURITY §5 header with a fresh nonce per request, shared with the renderer", async () => {
    const a = await run("/");
    const b = await run("/");
    const csp = a.res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    expect(a.forwarded("x-nonce")).toBe(nonce);
    // Next reads the nonce from the request CSP header while rendering.
    expect(a.forwarded("content-security-policy")).toBe(csp);
    expect(b.res.headers.get("content-security-policy")).not.toBe(csp);
    for (const header of [
      "strict-transport-security",
      "x-content-type-options",
      "referrer-policy",
      "permissions-policy",
      "cross-origin-opener-policy",
    ]) {
      expect(a.res.headers.get(header), header).toBeTruthy();
    }
  });

  it("generates a request id, returns it and forwards it to the app", async () => {
    const { res, forwarded } = await run("/sign-in");
    const id = res.headers.get("x-request-id");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(forwarded("x-request-id")).toBe(id);
  });

  it("[P0-12] forwards the request path as x-pathname for the layout gate, overwriting a client value", async () => {
    expect((await run("/dashboard/settings?x=1")).forwarded("x-pathname")).toBe(
      "/dashboard/settings",
    );
    const spoofed = await run("/admin/system", { "x-pathname": "/admin" });
    expect(spoofed.forwarded("x-pathname")).toBe("/admin/system");
  });

  it("ignores a client-supplied request id without a trusted proxy (log correlation can't be forged)", async () => {
    const { res } = await run("/", { "x-request-id": "attacker-chosen-id-123" });
    expect(res.headers.get("x-request-id")).not.toBe("attacker-chosen-id-123");
  });

  it("keeps a well-formed request id set by the trusted proxy, rejects a malformed one", async () => {
    vi.stubEnv("TRUSTED_PROXY", "caddy");
    expect(
      (await run("/", { "x-request-id": "caddy-abc-12345" })).res.headers.get("x-request-id"),
    ).toBe("caddy-abc-12345");
    vi.resetModules();
    expect(
      (await run("/", { "x-request-id": `bad id ${"x".repeat(80)}` })).res.headers.get(
        "x-request-id",
      ),
    ).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("[DR-02] /dev/* is a real 404 in production and on staging (public while T-23 is open, with headers), and served locally", async () => {
    for (const deployed of ["production", "staging"] as const) {
      vi.unstubAllEnvs();
      vi.resetModules();
      stubDeployedEnv(deployed);
      for (const path of ["/dev", "/dev/ui", "/dev/guard-check?mode=throw"]) {
        const { res } = await run(path);
        expect(res.status, `${deployed} ${path}`).toBe(404);
        expect(res.headers.get("content-security-policy")).toBeTruthy();
      }
      expect((await run("/developers")).res.status).toBe(200);
    }
    vi.unstubAllEnvs();
    vi.resetModules();
    expect((await run("/dev/ui")).res.status).toBe(200);
  });

  it("[P5-14] path normalising is linear, in the proxy and the layout gate", async () => {
    const { activeRoute } = await import("@/features/portal/routes");
    const { layoutRoute } = await import("@/server/portal/decide");
    await run("/"); // modules loaded, env parsed
    const long = `/${"/".repeat(20_000)}x`;
    const started = performance.now();
    expect((await run(`/a${long}`)).res.status).toBe(200);
    expect((await run(`/a/${"%2F".repeat(20_000)}x`)).res.status).toBe(200);
    expect(activeRoute(long)).toBeNull();
    layoutRoute("shop", long);
    expect(performance.now() - started).toBeLessThan(150);
  });

  it("[P2-05] the CDN twin has the CDN's headers locally; deployed it is a 404 with every page header", async () => {
    const path = "/dev-cdn/public/a.webp";
    const local = await run(path);
    expect(local.res.status).toBe(200);
    expect(local.res.headers.get("strict-transport-security")).toBeNull();
    for (const deployed of ["production", "staging"] as const) {
      vi.unstubAllEnvs();
      vi.resetModules();
      stubDeployedEnv(deployed);
      const { res } = await run(path);
      expect(res.status, deployed).toBe(404);
      expect(res.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
      expect(res.headers.get("strict-transport-security")).toBeTruthy();
      expect(res.headers.get("cross-origin-opener-policy")).toBeTruthy();
    }
  });

  it("[P2-05] [P2-08] the map tile origin is in img-src only on the pin-map pages", async () => {
    const { MAP_TILES } = await import("@/lib/map-tiles");
    const imgSrc = async (path: string): Promise<string> => {
      const csp = (await run(path)).res.headers.get("content-security-policy") ?? "";
      return csp.split("; ").find((d) => d.startsWith("img-src ")) ?? "";
    };
    for (const path of [
      "/dashboard/settings",
      "/dashboard/settings/",
      "/dashboard/settings?tab=x",
      "/join",
    ]) {
      expect(await imgSrc(path), path).toContain(MAP_TILES.origin);
    }
    for (const path of [
      "/",
      "/dashboard",
      "/dashboard/settingsx",
      "/dashboard/staff",
      "/joinx",
      "/s/ABC123",
    ]) {
      expect(await imgSrc(path), path).not.toContain(MAP_TILES.origin);
    }
  });

  it("[P4-01] the storage origin is in connect-src only on the pages that upload (dashboard, sell form)", async () => {
    const connectSrc = async (path: string): Promise<string> => {
      const csp = (await run(path)).res.headers.get("content-security-policy") ?? "";
      return csp.split("; ").find((d) => d.startsWith("connect-src ")) ?? "";
    };
    const base = await connectSrc("/");
    for (const path of ["/dashboard/settings", "/market/sell", "/market/sell/", "/market/sell/x"]) {
      const got = await connectSrc(path);
      expect(got.length, path).toBeGreaterThan(base.length);
    }
    for (const path of ["/market", "/market/sellx", "/market/listings/x", "/me"]) {
      expect(await connectSrc(path), path).toBe(base);
    }
  });

  it("[P5-14] every page and API request runs the proxy, prefetches too; build assets don't", async () => {
    const { unstable_doesMiddlewareMatch: matches } =
      await import("next/experimental/testing/server");
    const { config } = await import("./proxy");
    for (const headers of [
      {},
      { "next-router-prefetch": "1" },
      { "next-router-prefetch": "1", "next-router-segment-prefetch": "/_tree" },
      { purpose: "prefetch" },
    ]) {
      for (const url of [
        "/",
        "/wallet",
        "/dashboard/customers/42",
        "/admin/system",
        "/api/health",
        "/s/ABC123",
        "/t/abc",
        "/offers",
        "/offers/saved",
        "/market/mine",
        "/%6Fffers",
      ]) {
        expect(matches({ config, url, headers }), `${url} ${JSON.stringify(headers)}`).toBe(true);
      }
      for (const url of ["/_next/static/chunks/a.js", "/_next/image?url=x", "/favicon.ico"])
        expect(matches({ config, url, headers }), url).toBe(false);
    }
  });
});

describe("[P1-02] proxy: shop landing /s/[code]", () => {
  it("matches only /s/<one segment>", async () => {
    const { isLandingPath } = await import("./proxy");
    expect(isLandingPath("/s/ABC234")).toBe(true);
    expect(isLandingPath("/s/abc234/")).toBe(true);
    expect(isLandingPath("/s/")).toBe(false);
    expect(isLandingPath("/s/ABC234/join")).toBe(false);
    expect(isLandingPath("/shops/ABC234")).toBe(false);
  });

  it("HTML is never stored by a shared cache and carries a fresh nonce per request", async () => {
    const a = await run("/s/ABC234?src=qr");
    const b = await run("/s/ABC234?src=qr");
    expect(a.res.headers.get("cache-control")).toBe("private, no-store");
    const nonce = (r: Response) =>
      /'nonce-([A-Za-z0-9+/=]+)'/.exec(r.headers.get("content-security-policy") ?? "")?.[1];
    expect(nonce(a.res)).toBeDefined();
    expect(nonce(a.res)).not.toBe(nonce(b.res));
    expect(a.res.headers.get("content-security-policy")).not.toMatch(
      /script-src[^;]*'unsafe-inline'/,
    );
  });

  it("over the lookup limit: a friendly 429 page with Retry-After, never rendered", async () => {
    vi.doMock("@/server/security/landing-limit", () => ({
      checkLandingLimit: () =>
        Promise.resolve({ ok: false, remaining: 0, resetAt: new Date(Date.now() + 42_000) }),
    }));
    const { res } = await run("/s/ABC234");
    vi.doUnmock("@/server/security/landing-limit");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(41);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-middleware-next")).toBeNull();
    const html = await res.text();
    expect(html).toContain("Too many shop lookups");
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(
      res.headers.get("content-security-policy") ?? "",
    )?.[1];
    expect(html).toContain(`<style nonce="${nonce ?? "missing"}">`);
  });

  it("a malformed percent-escape is a 400, not a framework 500", async () => {
    const { res } = await run("/s/%E0%A4%A");
    expect(res.status).toBe(400);
  });

  it("other paths never consult the lookup limit", async () => {
    const check = vi.fn();
    vi.doMock("@/server/security/landing-limit", () => ({ checkLandingLimit: check }));
    await run("/wallet");
    await run("/s/ABC234/join");
    vi.doUnmock("@/server/security/landing-limit");
    expect(check).not.toHaveBeenCalled();
  });
});

describe("[P4-01] proxy: the Market's public pages have a per-IP limit (SECURITY §6, 300/min, fails open)", () => {
  const over = () =>
    Promise.resolve({ ok: false, remaining: 0, resetAt: new Date(Date.now() + 30_000) });

  it("over the limit: home, a search, a listing, a seller and the sell form answer 429 (raw and decoded paths)", async () => {
    for (const path of [
      "/market",
      "/market?q=bike",
      "/market/0b0c1d9e-0000-4000-8000-000000000000",
      "/market/seller/ABCD2345",
      "/market/sell",
      "/%6Darket",
      "/%6darket/mine",
    ]) {
      vi.doMock("@/server/security/landing-limit", () => ({
        checkLandingLimit: vi.fn(),
        checkOffersLimit: vi.fn(),
        checkMarketLimit: over,
      }));
      const { res } = await run(path);
      vi.doUnmock("@/server/security/landing-limit");
      expect(res.status, path).toBe(429);
      expect(res.headers.get("x-middleware-next"), path).toBeNull();
      expect(await res.text()).toContain("a lot of Market pages");
    }
  });

  it("under the limit the page goes on; other paths never consult it", async () => {
    const check = vi.fn(() => Promise.resolve(null));
    vi.doMock("@/server/security/landing-limit", () => ({
      checkLandingLimit: vi.fn(),
      checkOffersLimit: vi.fn(),
      checkMarketLimit: check,
    }));
    const { res } = await run("/market");
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(check).toHaveBeenCalledTimes(1);
    check.mockClear();
    await run("/wallet");
    await run("/marketx");
    await run("/api/market/uploads");
    vi.doUnmock("@/server/security/landing-limit");
    expect(check).not.toHaveBeenCalled();
  });
});

describe("[P3-05] proxy: the public offers pages have a per-IP limit (SECURITY §6)", () => {
  const over = () =>
    Promise.resolve({ ok: false, remaining: 0, resetAt: new Date(Date.now() + 30_000) });

  it("over the limit: the feed, a search and an offer answer 429, never rendered", async () => {
    for (const path of [
      "/offers",
      "/offers?q=coffee",
      "/offers/0b0c1d9e-0000-4000-8000-000000000000",
    ]) {
      vi.doMock("@/server/security/landing-limit", () => ({
        checkLandingLimit: vi.fn(),
        checkOffersLimit: over,
        checkMarketLimit: vi.fn(),
      }));
      const { res } = await run(path);
      vi.doUnmock("@/server/security/landing-limit");
      expect(res.status, path).toBe(429);
      expect(res.headers.get("x-middleware-next")).toBeNull();
      expect(await res.text()).toContain("Too many requests");
    }
  });

  it("[P3-13] a percent-escaped path the router decodes (/%6Fffers, /%73/<code>) is limited too", async () => {
    for (const path of [
      "/%6Fffers",
      "/%6fffers/0b0c1d9e-0000-4000-8000-000000000000",
      "/%73/ABC234",
      "/s/ABC%32%33%34",
    ]) {
      vi.doMock("@/server/security/landing-limit", () => ({
        checkLandingLimit: over,
        checkOffersLimit: over,
        checkMarketLimit: vi.fn(),
      }));
      const { res } = await run(path);
      vi.doUnmock("@/server/security/landing-limit");
      expect(res.status, path).toBe(429);
      expect(res.headers.get("x-middleware-next"), path).toBeNull();
    }
  });

  it("other paths never consult it", async () => {
    const check = vi.fn();
    vi.doMock("@/server/security/landing-limit", () => ({
      checkLandingLimit: vi.fn(),
      checkOffersLimit: check,
      checkMarketLimit: vi.fn(),
    }));
    await run("/wallet");
    await run("/offersx");
    vi.doUnmock("@/server/security/landing-limit");
    expect(check).not.toHaveBeenCalled();
  });
});

describe("[P2-14] proxy: NFC tag URL /t/[id]", () => {
  it("counts as a shop lookup: /t/<one segment> only", async () => {
    const { isLandingPath } = await import("./proxy");
    expect(isLandingPath("/t/0123456789abcdef0123")).toBe(true);
    expect(isLandingPath("/t/anything/")).toBe(true);
    expect(isLandingPath("/t/")).toBe(false);
    expect(isLandingPath("/t/0123456789abcdef0123/x")).toBe(false);
    expect(isLandingPath("/terms")).toBe(false);
  });

  it("over the lookup limit: the 429 page, never rendered; never stored by a shared cache", async () => {
    vi.doMock("@/server/security/landing-limit", () => ({
      checkLandingLimit: () =>
        Promise.resolve({ ok: false, remaining: 0, resetAt: new Date(Date.now() + 30_000) }),
    }));
    const { res } = await run("/t/0123456789abcdef0123");
    vi.doUnmock("@/server/security/landing-limit");
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });

  it("a malformed percent-escape is a 400", async () => {
    const { res } = await run("/t/%E0%A4%A");
    expect(res.status).toBe(400);
  });
});

describe("[P3-12] proxy: the weekly email unsubscribe page and endpoint (plan weekly-unsubscribe §7)", () => {
  it("[P3-12] never stored, no Referer leaves, not indexed; other pages keep the default referrer policy", async () => {
    for (const path of [
      "/email/weekly-unsubscribe?token=v1.x",
      "/email/weekly-unsubscribe/",
      "/api/email/weekly-unsubscribe?token=v1.x",
    ]) {
      const { res } = await run(path);
      expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      expect(res.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
    }
    const { res } = await run("/email/weekly-unsubscribe-other");
    expect(res.headers.get("referrer-policy")).not.toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("[P3-14] router prefetches of the page and endpoint still run the proxy (P3-14 security review L5)", async () => {
    const { unstable_doesMiddlewareMatch: matches } =
      await import("next/experimental/testing/server");
    const { config } = await import("./proxy");
    for (const headers of [{ "next-router-prefetch": "1" }, { purpose: "prefetch" }]) {
      for (const url of [
        "/email/weekly-unsubscribe?token=v1.x",
        "/api/email/weekly-unsubscribe?token=v1.x",
      ]) {
        expect(matches({ config, url, headers }), `${url} ${JSON.stringify(headers)}`).toBe(true);
      }
    }
  });

  it("[P3-14] a percent-encoded spelling the router decodes to the page gets the same headers (P3-D close L2)", async () => {
    for (const path of [
      "/email/weekly-%75nsubscribe?token=v1.x",
      "/%65mail/weekly-unsubscribe/",
      "/api/email/weekly%2Dunsubscribe",
    ]) {
      const { res } = await run(path);
      expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      expect(res.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
    }
  });
});

describe("[P5-14] proxy: the forgotten password pages (docs/plans/fu-A-pwreset.md rule 6)", () => {
  const PAGES = ["/staff/forgot-password", "/staff/reset-password"];

  it("[P5-14] never stored, no Referer leaves, not indexed, however the path is spelled", async () => {
    for (const path of [
      ...PAGES,
      "/staff/reset-password/",
      "/staff/reset%2Dpassword",
      "/%73taff/forgot-password",
    ]) {
      const { res } = await run(path);
      expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      expect(res.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
    }
    const { res } = await run("/staff/sign-in");
    expect(res.headers.get("referrer-policy")).not.toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("[P5-14] a prefetch doesn't skip them", async () => {
    const { unstable_doesMiddlewareMatch: matches } =
      await import("next/experimental/testing/server");
    const { config } = await import("./proxy");
    for (const url of PAGES) {
      expect(matches({ config, url, headers: { "next-router-prefetch": "1" } }), url).toBe(true);
    }
  });
});

describe("[P5-13] proxy: the Google reviewers' sign-in page (docs/plans/review-account.md W1)", () => {
  it("[P5-13] never stored and not indexed, however the path is spelled; its POST keeps an Origin", async () => {
    for (const path of ["/review-sign-in", "/review-sign-in/", "/review%2Dsign-in"]) {
      const { res } = await run(path);
      expect(res.headers.get("cache-control"), path).toBe("private, no-store");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
      expect(res.headers.get("referrer-policy"), path).not.toBe("no-referrer");
    }
    const { res } = await run("/review-sign-in-other");
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});
