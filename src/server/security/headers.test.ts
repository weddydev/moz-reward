import { globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, FILE_CSP, isFileRoute, securityHeaders } from "./headers";

const NONCE = "bm9uY2UtdGVzdA==";
const directives = (csp: string): Map<string, string> =>
  new Map(
    csp
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name = "", ...values] = d.split(/\s+/);
        return [name, values.join(" ")];
      }),
  );

describe("[P0-05] security headers (SECURITY §5)", () => {
  it("production header set (snapshot)", () => {
    expect(
      securityHeaders({
        nonce: NONCE,
        appEnv: "production",
        isDev: false,
        pathname: "/",
        cdnUrl: "https://cdn.mozrewards.co.uk",
      }),
    ).toMatchInlineSnapshot(`
      {
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'nonce-bm9uY2UtdGVzdA==' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.mozrewards.co.uk; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Permissions-Policy": "camera=(self), geolocation=(self), microphone=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), display-capture=(), browsing-topics=()",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      }
    `);
  });

  it("scripts run only with the request nonce (no unsafe-inline, no host allowlist), plus strict-dynamic", () => {
    const d = directives(
      contentSecurityPolicy({ nonce: NONCE, appEnv: "production", isDev: false }),
    );
    expect(d.get("script-src")).toBe(`'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    expect(d.get("object-src")).toBe("'none'");
    expect(d.get("frame-ancestors")).toBe("'none'");
    expect(d.get("base-uri")).toBe("'self'");
  });

  it("development adds only 'unsafe-eval' (React dev tooling); local/test don't upgrade http requests", () => {
    const d = directives(contentSecurityPolicy({ nonce: NONCE, appEnv: "local", isDev: true }));
    expect(d.get("script-src")).toBe(`'self' 'nonce-${NONCE}' 'strict-dynamic' 'unsafe-eval'`);
    expect(d.has("upgrade-insecure-requests")).toBe(false);
  });

  it("img-src includes the CDN origin only (not its path) and omits it when unset", () => {
    const withCdn = directives(
      contentSecurityPolicy({
        nonce: NONCE,
        appEnv: "staging",
        isDev: false,
        cdnUrl: "https://cdn.x.test/img/",
      }),
    );
    expect(withCdn.get("img-src")).toBe("'self' data: blob: https://cdn.x.test");
    const without = directives(
      contentSecurityPolicy({ nonce: NONCE, appEnv: "staging", isDev: false }),
    );
    expect(without.get("img-src")).toBe("'self' data: blob:");
  });

  it("[P2-05] img-src adds the map tile origin (origin only) when given, beside the CDN, and nothing else otherwise", () => {
    const map = directives(
      contentSecurityPolicy({
        nonce: NONCE,
        appEnv: "production",
        isDev: false,
        cdnUrl: "https://cdn.x.test/img/",
        mapTilesUrl: "https://tile.openstreetmap.org/17/1/2.png",
      }),
    );
    expect(map.get("img-src")).toBe(
      "'self' data: blob: https://cdn.x.test https://tile.openstreetmap.org",
    );
    // Tiles are images only: no other directive learns the origin.
    expect(map.get("connect-src")).toBe("'self'");
    const none = directives(
      contentSecurityPolicy({ nonce: NONCE, appEnv: "production", isDev: false }),
    );
    expect(none.get("img-src")).toBe("'self' data: blob:");
  });

  it("[P2-05] connect-src adds the upload origin (origin only) when given, and nothing else otherwise", () => {
    const up = directives(
      contentSecurityPolicy({
        nonce: NONCE,
        appEnv: "production",
        isDev: false,
        uploadUrl: "https://moz-rewards-private.acct.r2.cloudflarestorage.com/incoming/x",
      }),
    );
    expect(up.get("connect-src")).toBe(
      "'self' https://moz-rewards-private.acct.r2.cloudflarestorage.com",
    );
    const none = directives(
      contentSecurityPolicy({ nonce: NONCE, appEnv: "production", isDev: false }),
    );
    expect(none.get("connect-src")).toBe("'self'");
  });

  it("[P2-05] file routes (receipt PDFs and photos, the customer export) get the sandboxed file CSP, not the page CSP", () => {
    const csp = (pathname: string): string | undefined =>
      securityHeaders({ nonce: NONCE, appEnv: "production", isDev: false, pathname })[
        "Content-Security-Policy"
      ];
    const shop = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
    const receipt = "6f1f2b0e-7c11-4c39-9a51-0b5f6c1e6a4e";
    expect(FILE_CSP).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    for (const path of [
      `/api/me/receipts/${receipt}/pdf`,
      `/api/shops/${shop}/receipts/${receipt}/pdf`,
      `/api/shops/${shop}/receipts/${receipt}/photo`,
      "/api/customers/export",
      `/api/shops/${shop}/analytics`,
      "/api/data-export",
      "/api/me/data-export",
      "/api/admin/audit/export",
      "/api/me/share-cards/recap/2026-11",
      `/api/me/share-cards/reward/${receipt}`,
      // Other spellings of the same routes: escaped, a trailing slash, an escaped slash inside an ID.
      `/api/me/receipts/${receipt}/%70df`,
      "/api/customers/%65xport",
      "/api/customers/export/",
      "/%61pi/data-export/",
      "/api/me/receipts/a%2Fb/pdf",
    ])
      expect(csp(path), path).toBe(FILE_CSP);
    // Near misses and pages keep the page CSP.
    for (const path of [
      `/api/me/receipts/${receipt}`,
      `/api/shops/${shop}/receipts/${receipt}/photo/x`,
      "/api/customers/export/x",
      `/api/shops/${shop}/analytics/x`,
      "/api/data-export/x",
      "/api/me/data-exports",
      "/api/admin/audit/export/x",
      "/api/me/share-cards/recap",
      "/api/me/share-cards/recap/2026-11/x",
      "/dashboard/analytics",
      "/dashboard/settings",
      "/api/uploads",
      "/api/customers/export%",
      "/api/customers/EXPORT",
    ])
      expect(csp(path), path).toContain("script-src 'self' 'nonce-");
  });

  it("[P5-14] every route whose answer carries FILE_CSP is a file route (the proxy's header replaces the route's)", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const text = new Map(files.map((f) => [f, readFileSync(path.join("src", f), "utf8")]));
    const senders = files.filter((f) =>
      /"Content-Security-Policy": FILE_CSP/.test(text.get(f) ?? ""),
    );
    expect(senders.length).toBeGreaterThanOrEqual(9);
    // Shares a module with the customer export but answers JSON.
    const notFiles = new Set(["/api/customers/phone"]);
    for (const sender of senders) {
      const spec = `"@/${sender.replace(/\.tsx?$/, "")}"`;
      const routes = files.filter(
        (f) => f.endsWith("/route.ts") && (f === sender || text.get(f)?.includes(spec)),
      );
      expect(routes.length, `a route for ${sender}`).toBeGreaterThan(0);
      for (const route of routes) {
        const url = `/${route.slice("app/".length, -"/route.ts".length)}`.replace(/\[\w+\]/g, "x");
        if (!notFiles.has(url)) expect(isFileRoute(url), url).toBe(true);
      }
    }
  });

  it("[P5-14] path normalising is linear", () => {
    const long = `/${"%2F".repeat(20_000)}x`;
    const started = performance.now();
    expect(isFileRoute(long)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it("every page lets our own pages ask for the camera, and nobody else (KI-388)", () => {
    // The browser keeps the policy of the page it loaded: `camera=()` on /wallet also refused the scanner opened from it.
    for (const pathname of [
      "/",
      "/wallet",
      "/scan",
      "/sign-in",
      "/dashboard",
      "/dashboard/scan",
      "/s/ABC234",
    ]) {
      const policy = securityHeaders({
        nonce: NONCE,
        appEnv: "production",
        isDev: false,
        pathname,
      })["Permissions-Policy"];
      expect(policy, pathname).toMatch(/^camera=\(self\), /);
      for (const off of ["microphone", "payment", "usb", "display-capture"])
        expect(policy, pathname).toContain(`${off}=()`);
    }
  });

  it("only the scanners' camera file asks for the camera (the header allows it on every page)", () => {
    const asks = globSync("src/**/*.{ts,tsx}")
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /\.getUserMedia\(/.test(readFileSync(f, "utf8")));
    expect(asks).toEqual(["src/features/scan/camera.ts"]);
  });

  it("a nonce is required and must be base64", () => {
    expect(() =>
      contentSecurityPolicy({ nonce: "", appEnv: "production", isDev: false }),
    ).toThrow();
    expect(() =>
      contentSecurityPolicy({ nonce: "x'; script-src *", appEnv: "production", isDev: false }),
    ).toThrow();
  });
});
