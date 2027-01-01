import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * P5-09: every page route, read from the app's route tree, so a new page can't miss the accessibility sweep
 * (`tests/e2e/a11y/axe-sweep.spec.ts`). A page belongs to exactly one sweep area below or to `SWEEP_EXEMPT` with its
 * reason; `a11y-routes.test.ts` fails otherwise, and the sweep fails when an area skips one of its routes.
 */
const APP_DIR = path.join(process.cwd(), "src", "app");

/** URL patterns of every `page.tsx` under `appDir` (route groups dropped, `[param]` segments kept), sorted. */
export function pageRoutes(appDir: string = APP_DIR): string[] {
  return readdirSync(appDir, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep))
    .filter((parts) => /^page\.(tsx|ts|jsx|js|mdx)$/.test(parts.at(-1) ?? ""))
    .map(
      (parts) =>
        `/${parts
          .slice(0, -1)
          .filter((s) => !/^\(.*\)$/.test(s))
          .join("/")}`,
    )
    .sort();
}

/** The sweep's tests: each signs in, seeds its data, and opens all of its routes (some in several states). */
export const SWEEP_AREAS = {
  "customer-home": [
    "/wallet",
    "/wallet/[...rest]",
    "/shops/[id]",
    "/vault/[id]",
    "/scan",
    "/notifications",
    "/notifications/settings",
    "/game",
    "/game/leaderboard",
  ],
  "customer-market": [
    "/market",
    "/market/[id]",
    "/market/sellers/[code]",
    "/market/sell",
    "/market/sell/[id]",
    "/market/mine",
    "/market/appeals/[id]",
    "/offers",
    "/offers/[id]",
    "/offers/saved",
  ],
  "customer-me": [
    "/me",
    "/me/profile",
    "/me/security",
    "/me/privacy",
    "/me/privacy/delete",
    "/me/privacy/complaint",
  ],
  "shop-daily": [
    "/dashboard",
    "/dashboard/[...rest]",
    "/dashboard/requests",
    "/dashboard/scan",
    "/dashboard/customers",
    "/dashboard/customers/[id]",
    "/dashboard/suggestions",
    "/dashboard/feedback",
    "/dashboard/feedback/[id]",
  ],
  "shop-manage": [
    "/dashboard/offers",
    "/dashboard/offers/new",
    "/dashboard/offers/[id]",
    "/dashboard/announcements",
    "/dashboard/loyalty",
    "/dashboard/analytics",
    "/dashboard/kit",
    "/dashboard/staff",
    "/dashboard/settings",
  ],
  "admin-accounts": [
    "/admin",
    "/admin/[...rest]",
    "/admin/applications",
    "/admin/applications/[id]",
    "/admin/shops",
    "/admin/shops/[id]",
    "/admin/plans",
    "/admin/qr-nfc",
    "/admin/customers",
    "/admin/customers/[id]",
    "/admin/customers/requests",
    "/admin/customers/complaints/[id]",
  ],
  "admin-trust": [
    "/admin/moderation",
    "/admin/moderation/[id]",
    "/admin/fraud",
    "/admin/fraud/[id]",
    "/admin/featured",
    "/admin/content",
    "/admin/broadcasts",
    "/admin/audit",
    "/admin/team",
    "/admin/system",
  ],
  "public-account": [
    "/sign-in",
    "/sign-in/confirm",
    "/sign-in/link-expired",
    "/staff/sign-in",
    "/staff/security",
    "/staff/invite",
    "/staff/forgot-password",
    "/staff/reset-password",
    "/account/recovery/confirm",
    "/account/recovery/cancel",
    "/my-data/download",
    "/email/weekly-unsubscribe",
    "/delete-account",
    "/delete-account/done",
  ],
  "public-site": [
    "/",
    "/join",
    "/s/[code]",
    "/t/[id]",
    "/help",
    "/install",
    "/install/shops",
    "/offline",
    "/terms",
    "/terms/shop",
    "/privacy",
    "/vulnerability-disclosure",
    "/legal/[slug]",
  ],
} as const satisfies Record<string, readonly string[]>;

export type SweepArea = keyof typeof SWEEP_AREAS;

const DEV_PAGE = "developer page: a 404 outside development and test, never shown to a user";

/** Pages the sweep leaves out, each with its reason. Keep it short: a page a person can see belongs to an area. */
export const SWEEP_EXEMPT: Readonly<Record<string, string>> = {
  "/portal": "renders nothing: redirects to the user's home or the sign-in page (both swept)",
  "/not-open":
    "a 404 unless the site is private (open on the sweep's server); axe-checked while private in tests/e2e/private-site.spec.ts (W3)",
  "/review-sign-in":
    "a 404 unless the Google reviewers' switch is on (off on the sweep's server); its own spec opens it with the switch on (W7)",
  "/demo-terms":
    "a 404 unless DEMO_MODE is on (off on the sweep's server); axe-checked with demo mode on in tests/e2e/demo-notice.spec.ts (DI-04)",
  "/dev/ui": DEV_PAGE,
  "/dev/molten": DEV_PAGE,
  "/dev/guard-check": DEV_PAGE,
  "/dev/motion": DEV_PAGE,
  "/dev/motion/details": DEV_PAGE,
  "/dev/motion/shop/[id]": DEV_PAGE,
  "/dev/motion/slow": DEV_PAGE,
  "/dev/motion/tabs/[tab]": DEV_PAGE,
};

/** What is wrong with the sweep's coverage of `routes` (empty: every page is in exactly one place). */
export function sweepProblems(
  routes: readonly string[],
  areas: Readonly<Record<string, readonly string[]>> = SWEEP_AREAS,
  exempt: Readonly<Record<string, string>> = SWEEP_EXEMPT,
): string[] {
  const listed = [...Object.values(areas).flat(), ...Object.keys(exempt)];
  return [
    ...routes
      .filter((r) => !listed.includes(r))
      .map((r) => `${r}: neither swept nor exempt (tests/support/a11y-routes.ts)`),
    ...listed
      .filter((r) => !routes.includes(r))
      .map((r) => `${r}: listed, but the app has no such page`),
    ...listed.filter((r, i) => listed.indexOf(r) !== i).map((r) => `${r}: listed twice`),
    ...Object.entries(exempt)
      .filter(([, reason]) => reason.trim() === "")
      .map(([r]) => `${r}: exempt without a reason`),
  ];
}
