import { clientHeaders, expect, test } from "./support/test";
import {
  ADMIN_ROUTES,
  CUSTOMER_ROUTES,
  type PortalRoute,
  SHOP_ROUTES,
} from "../../src/features/portal/routes";
import { SITE_LEGAL_SLUGS } from "../../src/lib/legal-paths";
import type { APIRequestContext, APIResponse } from "@playwright/test";

/**
 * P5-08 step F (production build): caching headers over a route list (ARCHITECTURE §5 "CSP and caching";
 * DESIGN §12). Headers need the real server, so this is the brief's "integration test over a route list" as E2E.
 * - Every portal page, signed in: `private, no-store` (the proxy, P0-12), whatever the status.
 * - Public HTML: `private` and `no-store` (Next's dynamic default, ARCHITECTURE §5), so no shared cache stores it.
 * - `/robots.txt` and `/sitemap.xml` (force-dynamic, per APP_ENV): `max-age=0, must-revalidate`, always fresh
 *   (DECISIONS 16 Dec "P5-08 step F").
 * - Hashed build output (`/_next/static/*`): `public, max-age=31536000, immutable` (DECISIONS 14 Dec "P5-07 step
 *   B" accepts it being public). Unhashed files (`public/`, the manifest) are `max-age=0`; `/sw.js` is always re-checked.
 * - `/s/<unknown>`: a 404 that tells crawlers not to index it.
 */
const NO_STORE = "private, no-store";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** A well-formed id no row has: a dynamic segment's page answers its not-found (or 403), still per-user. */
const NO_SUCH_ID = "0199d3e0-0000-7000-8000-00000000dead";
const HTML = { accept: "text/html" };

const concrete = (path: string): string => path.replace(/\[[^\]/]+\]/g, NO_SUCH_ID);

async function walk(
  request: APIRequestContext,
  routes: readonly PortalRoute[],
): Promise<{ path: string; status: number; cacheControl: string | undefined }[]> {
  const headers = { ...HTML, ...clientHeaders() };
  const seen = [];
  for (const route of routes) {
    const path = concrete(route.path);
    const res = await request.get(path, { headers, maxRedirects: 0 });
    seen.push({ path, status: res.status(), cacheControl: res.headers()["cache-control"] });
  }
  return seen;
}

function expectPerUser(
  seen: { path: string; status: number; cacheControl: string | undefined }[],
): void {
  for (const { path, status, cacheControl } of seen) {
    expect(status, path).toBeLessThan(500);
    expect(cacheControl, path).toBe(NO_STORE);
  }
}

test.describe("[P5-08] caching headers", () => {
  // Each portal test opens every route of the table (~30–40 requests).
  test.describe.configure({ timeout: 120_000 });

  test("[P5-08] every customer route, signed in, is private, no-store", async ({
    page,
    signInAs,
  }) => {
    await signInAs("customer");
    const seen = await walk(page.request, CUSTOMER_ROUTES);
    expectPerUser(seen);
    // Signed in, the fixed (non-dynamic) pages render for real: the header is on the page itself, not a redirect.
    for (const s of seen.filter((r) => !r.path.includes(NO_SUCH_ID)))
      expect(s.status, s.path).toBe(200);
  });

  test("[P5-08] every shop route, signed in as the owner, is private, no-store", async ({
    page,
    signInAs,
  }) => {
    await signInAs("owner");
    const seen = await walk(page.request, SHOP_ROUTES);
    expectPerUser(seen);
    for (const s of seen.filter((r) => !r.path.includes(NO_SUCH_ID)))
      expect(s.status, s.path).toBe(200);
  });

  test("[P5-08] every admin route, signed in as the admin owner, is private, no-store", async ({
    page,
    signInAs,
  }) => {
    await signInAs("admin_owner", { totp: true });
    expectPerUser(await walk(page.request, ADMIN_ROUTES));
  });

  test("[P5-08] public pages are never storable by a shared cache", async ({ request }) => {
    const headers = { ...HTML, ...clientHeaders() };
    const paths = [
      "/",
      "/join",
      "/sign-in",
      "/staff/sign-in",
      "/staff/forgot-password",
      "/staff/reset-password",
      "/help",
      "/offline",
      "/privacy",
      "/terms",
      "/delete-account",
      ...SITE_LEGAL_SLUGS.map((slug) => `/legal/${slug}`),
    ];
    for (const path of paths) {
      const res = await request.get(path, { headers, maxRedirects: 0 });
      const cc = res.headers()["cache-control"];
      expect(res.status(), path).toBeLessThan(400);
      expect(cc, path).toMatch(/\bprivate\b/);
      expect(cc, path).toMatch(/\bno-store\b/);
      expect(cc, path).not.toMatch(/\b(public|s-maxage)\b/);
    }
  });

  test("[P5-08] hashed build output is immutable; unhashed files are re-checked", async ({
    request,
  }) => {
    const html = await (await request.get("/sign-in", { headers: clientHeaders() })).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?]+)"/g)].map((m) => m[1]);
    const kinds = new Map<string, string>();
    for (const url of assets) {
      const ext = /\.(\w+)$/.exec(url ?? "")?.[1];
      if (url && ext && !kinds.has(ext)) kinds.set(ext, url);
    }
    // The JS chunks and the CSS of the page, and a self-hosted font (next/font) the CSS loads.
    expect([...kinds.keys()]).toEqual(expect.arrayContaining(["css", "js"]));
    for (const sheet of assets.filter((u) => u?.endsWith(".css"))) {
      const css = await (await request.get(sheet ?? "")).text();
      const ref = /url\(["']?([^)"']+\.woff2)["']?\)/.exec(css)?.[1];
      if (ref) {
        kinds.set("woff2", new URL(ref, `http://x${sheet ?? ""}`).pathname);
        break;
      }
    }
    expect(kinds.get("woff2"), "a woff2 in the page's CSS").toMatch(/^\/_next\/static\/media\//);
    for (const url of kinds.values()) {
      const res = await request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()["cache-control"], url).toBe(IMMUTABLE);
    }
    const sw = await request.get("/sw.js");
    expect(sw.headers()["cache-control"]).toBe("no-cache");
    for (const url of ["/favicon.ico", "/manifest.webmanifest", "/icons/icon-192.png"]) {
      const res: APIResponse = await request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()["cache-control"] ?? "", url).toMatch(/\bmax-age=0\b/);
    }
    // Per environment and per request (the shop list changes): never served stale.
    for (const url of ["/robots.txt", "/sitemap.xml"]) {
      const res = await request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()["cache-control"], url).toMatch(/\bmax-age=0\b.*\bmust-revalidate\b/);
    }
  });

  test("[P5-08] an unknown /s/<code> is a 404 that is not indexed and not stored", async ({
    request,
  }) => {
    for (const path of ["/s/ZZZZZZ", "/s/0OIL1Z"]) {
      const res = await request.get(path, { headers: { ...HTML, ...clientHeaders() } });
      expect(res.status(), path).toBe(404);
      expect(res.headers()["cache-control"], path).toBe(NO_STORE);
      expect(await res.text(), path).toMatch(/<meta name="robots" content="noindex[^"]*"/);
    }
  });
});
