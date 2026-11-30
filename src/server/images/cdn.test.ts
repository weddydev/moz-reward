import { describe, expect, it } from "vitest";
import { CDN_CONTENT_TYPES, CDN_HEADERS, cdnResponseHeaders, isDevCdnPath } from "./cdn";

describe("[P2-05] CDN response headers (infra/cdn/headers.json, SECURITY §8)", () => {
  it("every response is nosniff, inline, sandboxed with no script source, and long-cached", () => {
    expect(CDN_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(CDN_HEADERS["Content-Disposition"]).toBe("inline");
    const csp = CDN_HEADERS["Content-Security-Policy"] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("sandbox");
    expect(csp).not.toMatch(/script-src/);
    expect(CDN_HEADERS["Cache-Control"]).toBe("public, max-age=31536000, immutable");
  });

  it("serves only the image types the images job writes: never HTML, SVG or a guess", () => {
    expect([...CDN_CONTENT_TYPES].sort()).toEqual(["image/avif", "image/webp"]);
    expect(cdnResponseHeaders("public/shops/s/u/h-640.avif", "image/avif")?.["Content-Type"]).toBe(
      "image/avif",
    );
    expect(cdnResponseHeaders("public/a.webp", "IMAGE/WEBP; charset=x")?.["Content-Type"]).toBe(
      "image/webp",
    );
    for (const t of ["text/html", "image/svg+xml", "application/octet-stream", "", undefined])
      expect(cdnResponseHeaders("public/a.webp", t), String(t)).toBeNull();
  });

  it("only public/ keys: receipt photos and incoming files are never served", () => {
    expect(cdnResponseHeaders("receipt-photos/s/u/h-640.avif", "image/avif")).toBeNull();
    expect(cdnResponseHeaders("incoming/s/u", "image/webp")).toBeNull();
  });

  it("the twin's path test", () => {
    expect(isDevCdnPath("/dev-cdn/public/a.webp")).toBe(true);
    expect(isDevCdnPath("/dev-cdn")).toBe(false);
    expect(isDevCdnPath("/dev-cdnx/a")).toBe(false);
    expect(isDevCdnPath("/dev/molten")).toBe(false);
  });
});
