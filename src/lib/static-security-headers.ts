/**
 * The security headers that don't depend on the request (SECURITY §5). Shared by `src/proxy.ts` (every page and
 * route, with the nonce CSP added) and `next.config.ts` (what the proxy skips: built files, the
 * image optimiser and the favicon; and prefetches — P0-19, SEC-10). No `server-only`: next.config.ts loads outside the React server graph. No secrets here.
 */

/**
 * `camera=(self)` on every page, not only on the scanners (`/scan`, `/dashboard/scan`): a browser keeps the policy of
 * the document it loaded, and the Scan button changes page without loading a new one, so `camera=()` on the page
 * before it refused the camera with no prompt (KI-388). Only our own pages may ask, and only the scanners' code does;
 * embedded frames never can.
 */
export const PERMISSIONS_POLICY = [
  "camera=(self)",
  "geolocation=(self)",
  "microphone=()",
  "payment=()",
  "usb=()",
  "bluetooth=()",
  "serial=()",
  "hid=()",
  "midi=()",
  "magnetometer=()",
  "gyroscope=()",
  "accelerometer=()",
  "display-capture=()",
  "browsing-topics=()",
].join(", ");

export function staticSecurityHeaders(): Record<string, string> {
  return {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // Browsers ignore HSTS over plain http, so sending it locally is harmless and keeps one code path.
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    // Same rule as CSP frame-ancestors 'none', for responses without our CSP (prefetches) and old browsers.
    "X-Frame-Options": "DENY",
  };
}
