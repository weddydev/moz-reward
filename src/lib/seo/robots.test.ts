import { describe, expect, it } from "vitest";
import { PORTAL_ROUTES } from "@/features/portal/routes";
import { robotsRules, type RobotsRules } from "./robots";

const ORIGIN = "https://app.mozrewards.com";

/**
 * RFC 9309 matching for one `User-agent: *` group: the longest matching rule wins, `Allow` wins a tie, no rule
 * means allowed. Our rules use plain prefixes only (no `*` or `$`), so a prefix test is the whole match.
 */
function allowed(rules: RobotsRules, path: string): boolean {
  const group = rules.rules;
  const list = (v: string | string[] | undefined): string[] =>
    v === undefined ? [] : Array.isArray(v) ? v : [v];
  let best: { len: number; allow: boolean } = { len: -1, allow: true };
  for (const [prefixes, allow] of [
    [list(group.disallow), false],
    [list(group.allow), true],
  ] as const) {
    for (const p of prefixes) {
      if (!path.startsWith(p)) continue;
      if (p.length > best.len || (p.length === best.len && allow)) best = { len: p.length, allow };
    }
  }
  return best.allow;
}

/** A concrete path for a route pattern (`/shops/[id]` → `/shops/abc`). */
const concrete = (pattern: string): string => pattern.replace(/\[[^\]]+\]/g, "abc");

const PUBLIC_PATHS = [
  "/",
  "/s/BREW42",
  "/s/BREW42?src=qr",
  "/offers",
  "/offers/123",
  "/join",
  "/legal/privacy-policy",
  "/privacy",
  "/terms",
  "/help",
  "/install",
  "/install/shops",
  "/market",
  "/market/123",
  "/market/sellers/ABC123",
  "/vulnerability-disclosure",
  "/.well-known/security.txt",
];

const PRIVATE_PATHS = [
  "/wallet",
  "/wallet/anything",
  "/shops/abc",
  "/vault/abc",
  "/me",
  "/me/privacy/delete",
  "/notifications/settings",
  "/scan",
  "/game",
  "/game/leaderboard",
  "/offers/saved",
  "/market/sell",
  "/market/sell/abc",
  "/market/mine",
  "/market/appeals/abc",
  "/dashboard",
  "/dashboard/requests",
  "/admin",
  "/admin/shops/abc",
  "/api/health/live",
  "/api/auth/sign-in",
  "/portal",
  "/staff/sign-in",
  "/sign-in",
  "/sign-in/confirm",
  "/account/recovery/confirm",
  "/delete-account",
  "/my-data/download",
  "/email/weekly-unsubscribe",
  "/t/0123456789abcdef0123",
  "/dev/molten",
  "/offline",
];

describe("[P5-08] robots.txt in production", () => {
  const rules = robotsRules("production", `${ORIGIN}/`);

  it("[P5-08] allows the public pages: /, /s/*, /offers, /join, /legal/* and the other visitor pages", () => {
    for (const path of PUBLIC_PATHS) expect(allowed(rules, path), path).toBe(true);
  });

  it("[P5-08] disallows the app, the dashboard, admin, the API and the per-user pages", () => {
    for (const path of PRIVATE_PATHS) expect(allowed(rules, path), path).toBe(false);
  });

  it("[P5-08] every signed-in portal route is disallowed and every public one allowed (follows the route table)", () => {
    for (const route of PORTAL_ROUTES) {
      const path = concrete(route.path);
      const isPublic = route.portal === "customer" && route.access === "public";
      expect(allowed(rules, path), path).toBe(isPublic);
      expect(allowed(rules, `${path}/child`), `${path}/child`).toBe(isPublic);
    }
  });

  it("[P5-08] points to the sitemap on the app's own origin", () => {
    expect(rules.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    expect(robotsRules("production", "https://app.mozrewards.com/some/path").sitemap).toBe(
      `${ORIGIN}/sitemap.xml`,
    );
  });

  it("[P5-08] has no redundant rule (a prefix another disallow already covers) and no duplicates", () => {
    const disallow = [rules.rules.disallow ?? []].flat();
    expect(new Set(disallow).size).toBe(disallow.length);
    for (const p of disallow) {
      expect(
        disallow.filter((q) => q !== p && p.startsWith(q)),
        p,
      ).toEqual([]);
    }
  });
});

describe("[P5-14] W3: robots.txt while production is private", () => {
  it("[P5-14] W3: Disallow: / for every crawler, and no sitemap line", () => {
    expect(robotsRules("production", ORIGIN, true)).toEqual({
      rules: { userAgent: "*", disallow: "/" },
    });
  });
});

describe("[P5-08] robots.txt outside production", () => {
  for (const appEnv of ["staging", "local", "test"] as const) {
    it(`[P5-08] ${appEnv}: Disallow: / for every crawler, and no sitemap line`, () => {
      const rules = robotsRules(appEnv, "https://staging.mozrewards.com");
      expect(rules).toEqual({ rules: { userAgent: "*", disallow: "/" } });
      for (const path of [...PUBLIC_PATHS, ...PRIVATE_PATHS]) {
        expect(allowed(rules, path), path).toBe(false);
      }
    });
  }
});
