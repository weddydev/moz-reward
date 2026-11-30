import "server-only";
import { env } from "@/server/env";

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
