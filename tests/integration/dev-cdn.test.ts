import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import * as cdnRoute from "@/app/dev-cdn/[...key]/route";
import { newId } from "@/lib/id";
import { CDN_HEADERS } from "@/server/images/cdn";
import { storage } from "@/server/integrations/storage";
import { ensureBucket } from "../support/storage";

/**
 * P2-05 header check on CDN responses (SECURITY §8): the local/test twin of the `cdn.` origin serves processed
 * public images with the headers in infra/cdn/headers.json and the stored Content-Type, and nothing else: no
 * HTML, no SVG, nothing outside `public/`. The real CDN carries the same file's headers (curl -I on staging, H-08b).
 */

beforeAll(async () => {
  await ensureBucket();
});

const get = (key: string, method: "GET" | "HEAD" = "GET") => {
  const parts = key.split("/");
  const req = new Request(`http://localhost:3100/dev-cdn/${key}`, { method });
  const ctx = { params: Promise.resolve({ key: parts }) };
  return method === "GET" ? cdnRoute.GET(req, ctx) : cdnRoute.HEAD(req, ctx);
};

describe("[P2-05] CDN twin: header check on every response", () => {
  it("[P2-05] a processed image: its stored type, nosniff, inline, sandboxed CSP, immutable cache", async () => {
    const key = `public/shops/${newId()}/${newId()}/abc-640.webp`;
    const body = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } })
      .webp()
      .toBuffer();
    await storage.put(key, body, "image/webp");
    const res = await get(key);
    expect(res.status).toBe(200);
    const headers = Object.fromEntries(res.headers);
    expect(headers["content-type"]).toBe("image/webp");
    for (const [name, value] of Object.entries(CDN_HEADERS))
      expect(headers[name.toLowerCase()], name).toBe(value);
    expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true);

    const head = await get(key, "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(body.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("[P2-05] HTML or SVG stored under public/ is never served, whatever its name says", async () => {
    const html = `public/shops/${newId()}/x.webp`;
    await storage.put(html, Buffer.from("<script>alert(1)</script>"), "text/html");
    const svg = `public/shops/${newId()}/x.svg`;
    await storage.put(svg, Buffer.from("<svg onload=alert(1)/>"), "image/svg+xml");
    for (const key of [html, svg]) {
      const res = await get(key);
      expect(res.status, key).toBe(404);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("[P2-05] nothing outside public/: receipt photos, incoming files, traversal and missing keys are 404", async () => {
    const receipt = `receipt-photos/${newId()}/${newId()}/a-640.webp`;
    await storage.put(receipt, Buffer.from("x"), "image/webp");
    for (const key of [
      receipt,
      `incoming/${newId()}/${newId()}`,
      "public/../receipt-photos/a",
      `public/${newId()}.webp`,
    ])
      expect((await get(key)).status, key).toBe(404);
  });
});
