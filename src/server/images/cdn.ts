import "server-only";
import type { UploadVariant } from "@/lib/uploads";
import { env } from "@/server/env";
import cdnRules from "../../../infra/cdn/headers.json";

/** Where the local/test CDN twin serves the uploads bucket's `public/` files (src/app/dev-cdn, P2-05). */
export const DEV_CDN_PATH = "/dev-cdn";

/**
 * The base URL public images are served from (SECURITY §8: a separate `cdn.` origin). Staging and production set
 * `S3_PUBLIC_BASE_URL` (the R2 custom domain); local and test use the app's own twin route, which answers with
 * the same headers the CDN rules add.
 */
export function publicImageBase(): string {
  const e = env();
  if (e.S3_PUBLIC_BASE_URL) return e.S3_PUBLIC_BASE_URL.replace(/\/+$/, "");
  if (e.APP_ENV === "local" || e.APP_ENV === "test")
    return `${new URL(e.APP_URL).origin}${DEV_CDN_PATH}`;
  throw new Error("S3_PUBLIC_BASE_URL is not set: public images have no CDN origin");
}

/** A public variant's URL. Only `public/` keys are ever served; anything else is a programming error. */
export function publicImageUrl(key: string): string {
  if (!key.startsWith("public/")) throw new Error(`not a public image key: ${key}`);
  return `${publicImageBase()}/${key}`;
}

/** P2-06: the storage key behind a public image URL of ours (the inverse of publicImageUrl), or null. */
export function publicImageKey(url: string): string | null {
  const base = `${publicImageBase()}/`;
  if (!url.startsWith(base)) return null;
  const key = url.slice(base.length);
  return /^public\/[A-Za-z0-9._\-/]+$/.test(key) && !key.includes("..") ? key : null;
}

/**
 * The variant to show at about `minWidth` CSS-pixel width: the smallest WebP at least that wide (every browser we
 * support decodes WebP), else the largest WebP, else any variant; null with none.
 */
export function pickVariant(
  variants: readonly UploadVariant[],
  minWidth: number,
): UploadVariant | null {
  const webp = variants.filter((v) => v.format === "webp").sort((a, b) => a.width - b.width);
  return webp.find((v) => v.width >= minWidth) ?? webp.at(-1) ?? variants[0] ?? null;
}

/**
 * The headers every CDN response carries (SECURITY §8), from `infra/cdn/headers.json`: the same file sets the
 * Cloudflare rule on the `cdn.` hostname, so the twin and the real CDN can't drift apart.
 */
export const CDN_HEADERS: Readonly<Record<string, string>> = cdnRules.headers;

/** The only Content-Types the CDN serves: what the images job writes. Never HTML, SVG or anything scriptable. */
export const CDN_CONTENT_TYPES: readonly string[] = cdnRules.contentTypes;

/** True for a path the local/test twin serves (`/dev-cdn/...`). */
export const isDevCdnPath = (pathname: string): boolean => pathname.startsWith(`${DEV_CDN_PATH}/`);

/**
 * The twin's answer for a stored object, or null when it must not be served: a key outside `public/`, or a
 * stored Content-Type that isn't one of the CDN's image types (served as-is, never sniffed or guessed from the
 * extension).
 */
export function cdnResponseHeaders(
  key: string,
  storedType: string | undefined,
): Record<string, string> | null {
  if (!key.startsWith("public/")) return null;
  const type = storedType?.split(";")[0]?.trim().toLowerCase();
  if (!type || !CDN_CONTENT_TYPES.includes(type)) return null;
  return { ...CDN_HEADERS, "Content-Type": type };
}
