import { randomBytes, randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { isPortalPath } from "@/features/portal/routes";
import { MAP_PAGE_PATHS, MAP_TILES } from "@/lib/map-tiles";
import { FORGOT_PASSWORD_PATH, RESET_PASSWORD_PATH } from "@/lib/password-reset";
import { REVIEW_SIGN_IN_PAGE_PATH } from "@/lib/review-access";
import { trimTrailingSlashes } from "@/lib/trim-slashes";
import { UPLOAD_PAGE_PATHS } from "@/lib/uploads";
import {
  WEEKLY_UNSUBSCRIBE_API_PATH,
  WEEKLY_UNSUBSCRIBE_PAGE_PATH,
} from "@/lib/weekly-unsubscribe";
import { env } from "@/server/env";
import { CDN_HEADERS, isDevCdnPath } from "@/server/images/cdn";
import { presignOrigin } from "@/server/integrations/storage/origin";
import { decodedPath, securityHeaders } from "@/server/security/headers";
import {
  checkLandingLimit,
  checkMarketLimit,
  checkOffersLimit,
} from "@/server/security/landing-limit";
import { retryAfterSec } from "@/server/security/rate-limit";
import { colourTokens } from "@/styles/tokens";

/**
 * Proxy (Next 16's middleware; Node runtime) — P0-05, SECURITY §5.
 * - Per-request CSP nonce: set on the request (Next reads it while rendering and nonces its own scripts) and
 *   on the response, with the rest of the security headers.
 * - `x-request-id`: generated here (or kept from the trusted proxy when well-formed), forwarded to the app
 *   for log correlation and returned to the client.
 * - `/dev/*` answers a real 404 in production (a page-level notFound() would stream a 200).
 * - `x-pathname`: the request path, forwarded for the portal layout gate (P0-12) and the view-as page audit; the
 *   client's own value never gets through, so the matcher may not skip any request that reaches a page (P5-14).
 * - `Cache-Control: private, no-store` on portal paths (P0-12) and shop landing pages (P1-02).
 * - `Clear-Site-Data: "cache"` on the sign-out POST (P1-14, design check M3): defence in depth for the HTTP cache;
 *   the member card's Cache Storage entry is cleared by the page itself (SignOutButton, CardCacheGuard).
 * - `/s/<code>` and the NFC tag URL `/t/<id>` (P2-14): per-IP shop-lookup limit (P1-02, C-15) before any render,
 *   so a refused request never reaches the cache or the database; over the limit → a friendly 429 page with
 *   Retry-After.
 * - The weekly email unsubscribe page and endpoint (their URL carries a signed token): `Cache-Control: private,
 *   no-store`, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex` (plan weekly-unsubscribe §7). The same for
 *   the forgotten password pages (P5-14; their link's token is in the fragment, which never gets here).
 * - The Google reviewers' sign-in page (W7): `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`.
 */
export const SIGN_OUT_PATH = "/api/auth/sign-out";

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

const EMAILED_LINK_PATHS: ReadonlySet<string> = new Set([
  WEEKLY_UNSUBSCRIBE_PAGE_PATH,
  WEEKLY_UNSUBSCRIBE_API_PATH,
  FORGOT_PASSWORD_PATH,
  RESET_PASSWORD_PATH,
]);
/** The unsubscribe page and endpoint and the password link pages, with or without a trailing slash. */
const isEmailedLinkPath = (pathname: string): boolean =>
  EMAILED_LINK_PATHS.has(trimTrailingSlashes(pathname));

/** The Google reviewers' sign-in page (W7): not indexed, never stored. No `no-referrer`: its POST must carry an Origin. */
const isReviewSignInPath = (pathname: string): boolean =>
  trimTrailingSlashes(pathname) === REVIEW_SIGN_IN_PAGE_PATH;

function requestId(request: NextRequest, trustedProxy: string): string {
  const incoming = request.headers.get("x-request-id");
  return trustedProxy !== "none" && incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

/** True when the path's percent-escapes decode (a malformed one makes the framework fail with a 500). */
function decodes(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

/** Pages whose browser code PUTs files straight to storage (presigned upload URLs): CSP connect-src allows it. */
const uploadsAllowed = (pathname: string): boolean =>
  UPLOAD_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Pages that show a pin map (OSM tiles, DECISIONS 1 Dec): CSP img-src allows the tile origin. */
const mapTilesAllowed = (pathname: string): boolean =>
  MAP_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/**
 * A shop lookup path: a shop landing `/s/<anything>` or an NFC tag URL `/t/<anything>` (P2-14), each a lookup by
 * a code or ID; the page decides whether it is valid.
 */
export const isLandingPath = (pathname: string): boolean => /^\/[st]\/[^/]+\/?$/.test(pathname);

const isOffersPath = (pathname: string): boolean => /^\/offers(\/|$)/.test(pathname);
const isMarketPath = (pathname: string): boolean => /^\/market(\/|$)/.test(pathname);

const TOO_MANY = {
  lookups: ["Too many shop lookups", "You've looked up a lot of shops in a short time."],
  offers: ["Too many requests", "You've opened a lot of offers in a short time."],
  market: ["Too many requests", "You've opened a lot of Market pages in a short time."],
} as const;

function tooMany(kind: keyof typeof TOO_MANY, waitSec: number, nonce: string): NextResponse {
  const [title, message] = TOO_MANY[kind];
  const minutes = waitSec <= 60 ? "a minute" : `${String(Math.ceil(waitSec / 60))} minutes`;
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Moz Rewards</title><style nonce="${nonce}">body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:${colourTokens.pearl};color:${colourTokens.ink};padding:16px}main{max-width:28rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}</style></head><body><main><h1>${title}</h1><p>${message} Please try again in ${minutes}.</p></main></body></html>`;
  return new NextResponse(html, {
    status: 429,
    headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": String(waitSec) },
  });
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const e = env();
  const nonce = randomBytes(16).toString("base64");
  const { pathname } = request.nextUrl;
  const localOnly = e.APP_ENV === "local" || e.APP_ENV === "test";
  // The local/test CDN twin answers like the `cdn.` origin (infra/cdn/headers.json), not like a page. Elsewhere the
  // path is a 404 with the page headers.
  const cdnTwin = localOnly && isDevCdnPath(pathname);
  const headers = cdnTwin
    ? { ...CDN_HEADERS }
    : securityHeaders({
        nonce,
        appEnv: e.APP_ENV,
        isDev: process.env.NODE_ENV === "development",
        cdnUrl: e.S3_PUBLIC_BASE_URL || e.CDN_URL,
        uploadUrl: uploadsAllowed(pathname)
          ? presignOrigin({
              endpoint: e.S3_ENDPOINT,
              bucket: e.S3_PRIVATE_BUCKET,
              pathStyle: e.S3_FORCE_PATH_STYLE,
            })
          : undefined,
        mapTilesUrl: mapTilesAllowed(pathname) ? MAP_TILES.origin : undefined,
        pathname,
      });
  const id = requestId(request, e.TRUSTED_PROXY);

  // The router decodes percent-escapes, so `/%73/<code>` or `/%6Fffers` would reach the page: the limits test the
  // raw path and the decoded one (P3-B security re-review; raw too, since `/s/a%2Fb` decodes to two segments).
  const routed = decodedPath(pathname);
  const landing = isLandingPath(pathname) || isLandingPath(routed);
  const market = !landing && (isMarketPath(pathname) || isMarketPath(routed));
  const lookup = landing
    ? await checkLandingLimit(request.headers)
    : isOffersPath(pathname) || isOffersPath(routed)
      ? await checkOffersLimit(request.headers)
      : market
        ? await checkMarketLimit(request.headers)
        : null;

  let response: NextResponse;
  if (
    // /dev/* and the CDN twin: local and tests only (DR-02: staging is public while T-23 is open; DevGate repeats it).
    !localOnly &&
    (pathname === "/dev" || pathname.startsWith("/dev/") || isDevCdnPath(pathname))
  ) {
    response = new NextResponse("Not found", { status: 404 });
  } else if (landing && !decodes(pathname)) {
    response = new NextResponse("Bad request", { status: 400 });
  } else if (lookup && !lookup.ok) {
    response = tooMany(
      landing ? "lookups" : market ? "market" : "offers",
      retryAfterSec(lookup),
      nonce,
    );
  } else {
    const forwarded = new Headers(request.headers);
    forwarded.set("x-nonce", nonce);
    forwarded.set("content-security-policy", headers["Content-Security-Policy"] ?? "");
    forwarded.set("x-request-id", id);
    // The page path for the group layout gate (src/server/portal/gate.ts): set here, so a client value is
    // overwritten. The layout only uses it to pick a route from the table (never as a returnTo).
    forwarded.set("x-pathname", pathname);
    response = NextResponse.next({ request: { headers: forwarded } });
  }
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  response.headers.set("x-request-id", id);
  // Portal pages are per-user (P0-12): never stored, whatever the framework would default to.
  // Shop landing HTML is never stored by a shared cache (ARCHITECTURE §5: only its public data is cached).
  if (isPortalPath(pathname) || landing) response.headers.set("Cache-Control", "private, no-store");
  // Raw and decoded, as the limits above: `/email/weekly-%75nsubscribe` reaches the same page (P3-D close L2).
  if (isEmailedLinkPath(pathname) || isEmailedLinkPath(routed)) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex");
  }
  if (isReviewSignInPath(pathname) || isReviewSignInPath(routed)) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Robots-Tag", "noindex");
  }
  if (pathname === SIGN_OUT_PATH && request.method === "POST") {
    response.headers.set("Clear-Site-Data", '"cache"');
  }
  return response;
}

export const config = {
  matcher: [
    // Everything except build assets and the favicon; API routes included (request id, headers). Prefetches too
    // (P5-14): `x-pathname`, the headers and the per-IP limits must hold for every request that reaches a page.
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
