import "server-only";
import { staticSecurityHeaders } from "@/lib/static-security-headers";
import { trimTrailingSlashes } from "@/lib/trim-slashes";

/**
 * Security headers (P0-05, SECURITY §5), applied by `src/proxy.ts` to every page and route response.
 *
 * CSP: scripts run only with the per-request nonce (`'strict-dynamic'` lets a trusted script load the
 * chunks it needs, e.g. Next's runtime and Turnstile). Styles allow `'unsafe-inline'`: React renders
 * `style` attributes into the server HTML, which a style nonce can't cover; SECURITY §5 requires nonces for
 * scripts (DECISIONS 2026-11-09). `'unsafe-eval'` only in development (React dev tooling).
 */
export type HeaderInput = {
  nonce: string;
  appEnv: "local" | "test" | "staging" | "production";
  isDev: boolean;
  cdnUrl?: string | undefined;
  /** The storage origin presigned uploads go to, on the pages that upload (P2-05); omitted elsewhere. */
  uploadUrl?: string | undefined;
  /** The map tile server, on the pages that show a pin map (P2-05, `MAP_PAGE_PATHS`); omitted elsewhere. */
  mapTilesUrl?: string | undefined;
};

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function contentSecurityPolicy({
  nonce,
  appEnv,
  isDev,
  cdnUrl,
  uploadUrl,
  mapTilesUrl,
}: HeaderInput): string {
  if (!BASE64.test(nonce)) throw new Error("CSP nonce must be a non-empty base64 string");
  const cdn = cdnUrl ? ` ${new URL(cdnUrl).origin}` : "";
  const upload = uploadUrl ? ` ${new URL(uploadUrl).origin}` : "";
  const tiles = mapTilesUrl ? ` ${new URL(mapTilesUrl).origin}` : "";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${cdn}${tiles}`,
    "font-src 'self'",
    `connect-src 'self'${upload}`,
    "frame-src https://challenges.cloudflare.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  // Locally the app runs on plain http; upgrading would break every sub-resource.
  if (appEnv === "staging" || appEnv === "production") directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

/**
 * The CSP for responses that are a file (SECURITY §8): no script, no sub-resource, a sandboxed origin, never framed.
 * The proxy sets it on FILE_ROUTES itself, since its headers replace the ones a route sets (a route's own CSP never
 * reached the browser before P2-05); the routes send the same value for defence in depth.
 */
export const FILE_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

/**
 * Routes whose body is a file (receipt PDFs and photos, the customer export CSV, the analytics CSV, DSAR zips, the
 * audit log CSV, share-card PNGs, a moderator's and a seller's view of a private listing photo).
 */
const SEG = "[^/]+";
const FILE_ROUTES: readonly RegExp[] = [
  new RegExp(`^/api/me/receipts/${SEG}/pdf$`),
  new RegExp(`^/api/shops/${SEG}/receipts/${SEG}/(pdf|photo)$`),
  /^\/api\/customers\/export$/,
  new RegExp(`^/api/shops/${SEG}/analytics$`),
  /^\/api\/(me\/)?data-export$/,
  /^\/api\/admin\/audit\/export$/,
  new RegExp(`^/api/me/share-cards/${SEG}/${SEG}$`),
  /^\/api\/admin\/moderation\/photo$/,
  /^\/api\/market\/uploads\/preview$/,
];

/** The path as the router reads it, percent-escapes decoded; unchanged when they don't decode. */
export function decodedPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/** Raw and decoded, with or without a trailing slash: `/api/customers/%65xport` reaches the same file. */
export const isFileRoute = (pathname: string): boolean =>
  [pathname, decodedPath(pathname)]
    .map(trimTrailingSlashes)
    .some((p) => FILE_ROUTES.some((r) => r.test(p)));

export function securityHeaders(input: HeaderInput & { pathname: string }): Record<string, string> {
  return {
    "Content-Security-Policy": isFileRoute(input.pathname)
      ? FILE_CSP
      : contentSecurityPolicy(input),
    ...staticSecurityHeaders(),
  };
}
