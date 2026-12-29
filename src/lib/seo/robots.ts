import { PORTAL_ROUTES } from "@/features/portal/routes";

/** The deployment, as `APP_ENV` names it (src/server/env.ts). */
export type SeoAppEnv = "local" | "test" | "staging" | "production";

/** One `User-agent: *` group, in the shape `MetadataRoute.Robots` takes (src/app/robots.ts). */
export type RobotsRules = {
  rules: { userAgent: string; allow?: string | string[]; disallow?: string | string[] };
  sitemap?: string;
};

/**
 * Private paths outside the portal route table: the API, sign-in and account flows reached from emails, NFC tag
 * redirects, the dev pages (404 in production) and the offline fallback.
 */
const PRIVATE_PREFIXES = [
  "/api/",
  "/portal",
  "/staff/",
  "/sign-in",
  "/account/",
  "/delete-account",
  "/my-data",
  "/email/",
  "/t/",
  "/dev",
  "/offline",
] as const;

/** A route pattern's fixed start: `/shops/[id]` → `/shops/`, `/wallet` → `/wallet`. */
const staticPrefix = (pattern: string): string => {
  const at = pattern.indexOf("[");
  return at === -1 ? pattern : pattern.slice(0, at);
};

const isPublicRoute = (r: (typeof PORTAL_ROUTES)[number]): boolean =>
  r.portal === "customer" && r.access === "public";

/** The concrete path a pattern stands for in the overlap check (`[id]` → a one-character segment). */
const sample = (pattern: string): string => pattern.replace(/\[[^\]]+\]/g, "x");

function productionRules(): { allow: string[]; disallow: string[] } {
  const wanted = [
    ...PORTAL_ROUTES.filter((r) => !isPublicRoute(r)).map((r) => staticPrefix(r.path)),
    ...PRIVATE_PREFIXES,
  ];
  // Only the shortest prefix of a family is needed (`/me` covers `/me/security`).
  const disallow = [...new Set(wanted)]
    .filter((p, _, all) => !all.some((q) => q !== p && p.startsWith(q)))
    .sort();
  // A public page under a private prefix (`/market/sellers/[code]` under `/market/sell`) gets an Allow line longer
  // than that prefix: RFC 9309's longest match then lets it through.
  const allow = ["/"];
  for (const route of PORTAL_ROUTES.filter(isPublicRoute)) {
    const path = sample(route.path);
    const blocking = disallow.filter((p) => path.startsWith(p));
    if (blocking.length === 0) continue;
    const prefix = staticPrefix(route.path);
    if (blocking.some((p) => p.length >= prefix.length)) {
      throw new Error(`robots: public route ${route.path} sits under a private prefix`);
    }
    allow.push(prefix);
  }
  return { allow: [...new Set(allow)], disallow };
}

/**
 * robots.txt for one deployment (P5-08). Production: everything a visitor may open is allowed (`/`, `/s/*`,
 * `/offers`, `/join`, `/legal/*`, …); the customer app, the dashboard, admin, the API and the per-user pages are
 * disallowed, derived from the portal route table so a new signed-in route is covered without an edit here; the
 * sitemap sits on the app's own origin. Staging, local and test disallow everything and name no sitemap; so does production
 * while it is private (W3).
 */
export function robotsRules(appEnv: SeoAppEnv, appUrl: string, sitePrivate = false): RobotsRules {
  if (appEnv !== "production" || sitePrivate) return { rules: { userAgent: "*", disallow: "/" } };
  const { allow, disallow } = productionRules();
  return {
    rules: { userAgent: "*", allow, disallow },
    sitemap: `${new URL(appUrl).origin}/sitemap.xml`,
  };
}
