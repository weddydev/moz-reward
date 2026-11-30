import "server-only";
import { env } from "@/server/env";
import { cdnResponseHeaders, CDN_HEADERS } from "@/server/images/cdn";
import { storage } from "@/server/integrations/storage";

/**
 * The local/test twin of the `cdn.` origin (P2-05, SECURITY §8): serves the uploads bucket's `public/` files with
 * the CDN's headers (`infra/cdn/headers.json`) and the stored Content-Type, so pages and tests load processed
 * images the way staging does. Staging and production answer 404 here (the proxy too): their images come from
 * the real CDN. Read-only: GET and HEAD.
 */
const notFound = (): Response =>
  new Response("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": CDN_HEADERS["Content-Security-Policy"] ?? "default-src 'none'",
      "Cache-Control": "no-store",
    },
  });

export async function serveDevCdn(parts: readonly string[], head = false): Promise<Response> {
  const e = env();
  if (e.APP_ENV !== "local" && e.APP_ENV !== "test") return notFound();
  const key = parts.join("/");
  if (!key.startsWith("public/")) return notFound();
  let found;
  try {
    found = await storage.get(key);
  } catch (err) {
    // An unsafe key (storage refuses `..`, backslashes, odd characters) is simply not there.
    if (err instanceof Error && err.message.startsWith("invalid storage key")) return notFound();
    throw err;
  }
  if (!found) return notFound();
  const headers = cdnResponseHeaders(key, found.contentType);
  if (!headers) return notFound();
  return new Response(head ? null : new Uint8Array(found.body), {
    status: 200,
    headers: { ...headers, "Content-Length": String(found.body.length) },
  });
}
