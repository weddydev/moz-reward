import { expect, test } from "./support/test";

/**
 * Security baseline in a real browser (SECURITY §5). Header values are unit-tested in
 * src/server/security/headers.test.ts; here we prove the browser enforces them and the app still works.
 */
test.describe("[P0-05] security headers and CSP", () => {
  test("[P0-05] pages carry the security headers, a nonce CSP and a request id, and still hydrate", async ({
    page,
  }) => {
    const res = await page.goto("/sign-in");
    const headers = res?.headers() ?? {};
    expect(headers["content-security-policy"]).toMatch(
      /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/,
    );
    expect(headers["strict-transport-security"]).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["permissions-policy"]).toContain("camera=(self)");
    expect(headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers["x-powered-by"]).toBeUndefined();
    // Hydrated: the submit button is enabled only after React takes over (useHydrated).
    await expect(page.getByRole("button", { name: /email me a sign-in link/i })).toBeEnabled();
  });
});

test.describe("[P0-19] prefetch responses carry the security headers (SEC-10)", () => {
  // The proxy runs for prefetches as for any page (P5-14), so they get its CSP too.
  for (const prefetch of [
    { "next-router-prefetch": "1", rsc: "1" },
    { purpose: "prefetch" },
  ] as const) {
    test(`[P0-19] ${Object.keys(prefetch).join(" + ")}`, async ({ request }) => {
      const res = await request.get("/sign-in", { headers: prefetch });
      const h = res.headers();
      expect(h["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains; preload");
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["cross-origin-opener-policy"]).toBe("same-origin");
      expect(h["permissions-policy"]).toContain("camera=(self)");
      expect(h["x-frame-options"]).toBe("DENY");
      expect(h["content-security-policy"]).toContain("'nonce-");
      expect(h["cache-control"]).toContain("no-store");
    });
  }

  test("[P0-19] normal pages keep the proxy's nonce CSP and frame-ancestors, with the same static set", async ({
    request,
  }) => {
    const h = (await request.get("/sign-in")).headers();
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains; preload");
  });
});

// The proxy's matcher leaves these out, so `next.config.ts` has to name them (ZAP 10035 and 10063; W6 398).
test.describe("[P5-14] files outside the proxy carry the static security headers", () => {
  test("[P5-14] a built script, style sheet and font, and the favicon", async ({ request }) => {
    const html = await (await request.get("/sign-in")).text();
    const built = (ext: string) =>
      new RegExp(`/_next/static/[^"\\\\]+\\.${ext}`).exec(html)?.[0] ?? `no .${ext} on the page`;
    for (const [path, type, cache] of [
      [built("js"), "application/javascript", "public, max-age=31536000, immutable"],
      [built("css"), "text/css", "public, max-age=31536000, immutable"],
      [built("woff2"), "font/woff2", "public, max-age=31536000, immutable"],
      ["/favicon.ico", "image/x-icon", "public, max-age=0, must-revalidate"],
    ] as const) {
      const res = await request.get(path);
      const h = res.headers();
      expect(res.status(), path).toBe(200);
      expect(h, path).toMatchObject({
        "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "cross-origin-opener-policy": "same-origin",
        "x-frame-options": "DENY",
      });
      expect(h["permissions-policy"], path).toContain("camera=(self)");
      // What the browser, Cloudflare and the service worker rely on stays as Next sets it.
      expect(h["content-type"], path).toContain(type);
      expect(h["cache-control"], path).toBe(cache);
      expect(h["content-security-policy"], path).toBeUndefined();
    }
  });
});
