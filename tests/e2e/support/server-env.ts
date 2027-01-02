import { createHash } from "node:crypto";

/**
 * Loaded by playwright.config (compiled as CommonJS), so it must not import server or migration code.
 * The E2E server runs beside `pnpm dev` (3000) on its own port, build folder and database.
 */
export const E2E_PORT = 3100;

/**
 * W7 (C-327): the Google reviewers' code on the E2E server only, in the real one's shape (32 base62 characters). Made
 * up and public: the server holds its SHA-256, and the sign-in stays closed until a spec turns the switch on.
 */
export const E2E_REVIEW_CODE = "E2eReviewSignInCodeForTestsOnly1";

/**
 * The E2E browsers' UI language (KI-361). Chromium formats native date and time inputs (`dd/mm/yyyy`, 24h) by its UI
 * language, not by the context's `locale`, and on Linux reads it from `LANGUAGE`; WebKit follows `locale`. Node's
 * ICU ignores `LANGUAGE`, so the server is unaffected. Given only to the Chromium projects' own launch env
 * (`chromiumLanguageUse`, playwright.config.ts): set for every browser, it slowed Linux WebKit and left the redeem
 * sheet open after Escape (redemption.spec J3 iphone14: 2/180 failed, 46 min, against 180/180 in 35 min without it;
 * spec-repeat 49149119215 vs 49149122339). The Linux container's browser server can't take a per-browser env, so
 * scripts/e2e-linux.ts sets it for the container (local `pnpm e2e:linux` only).
 */
export const BROWSER_LANGUAGE = "en_GB";

/** A Chromium project's `use` addition: its own launch env with `LANGUAGE` (nothing through a remote browser server). */
export function chromiumLanguageUse(opts: {
  remote: boolean;
  env: Record<string, string | undefined>;
}): {
  launchOptions?: { env: Record<string, string | undefined> };
} {
  if (opts.remote) return {};
  return { launchOptions: { env: { ...opts.env, LANGUAGE: BROWSER_LANGUAGE } } };
}

/** `<DATABASE_URL_TEST db>_e2e`, e.g. moz_test_e2e (same naming as tests/support/db.ts e2eDbName). */
export function e2eDbUrl(): string {
  const base = process.env.DATABASE_URL_TEST;
  if (!base) throw new Error("DATABASE_URL_TEST is not set (see .env.example)");
  const u = new URL(base);
  u.pathname = `${u.pathname}_e2e`;
  return u.toString();
}

/**
 * The E2E database as one of the RLS roles (P0-20), with the password from the developer's matching
 * DATABASE_URL* when it names that role (`.env.example` defaults), else role:role. Same rule as
 * tests/support/db.ts roleUrl (kept separate: this file can't import server code).
 */
function e2eRoleUrl(role: "moz_app" | "moz_auth" | "moz_worker", envName: string): string {
  const u = new URL(e2eDbUrl());
  const configured = process.env[envName];
  const fromEnv = configured ? new URL(configured) : null;
  u.username = role;
  u.password =
    fromEnv && decodeURIComponent(fromEnv.username) === role
      ? decodeURIComponent(fromEnv.password)
      : role;
  return u.toString();
}

/** Environment for the E2E server *and* the Playwright process (specs use factories against the same DB). */
export function e2eServerEnv(): Record<string, string> {
  const db = e2eDbUrl();
  return {
    APP_ENV: "test",
    APP_URL: `http://localhost:${E2E_PORT}`,
    // The server runs as the RLS roles, like staging; factories (test API, specs) use the owner URL.
    DATABASE_URL: e2eRoleUrl("moz_app", "DATABASE_URL"),
    DATABASE_URL_AUTH: e2eRoleUrl("moz_auth", "DATABASE_URL_AUTH"),
    DATABASE_URL_WORKER: e2eRoleUrl("moz_worker", "DATABASE_URL_WORKER"),
    DATABASE_URL_MIGRATIONS: db,
    EMAIL_PROVIDER: "smtp",
    SMTP_HOST: process.env.SMTP_HOST ?? "localhost",
    // The day's mail count outlives a run (Redis), and five projects send several hundred: with the real cap (400) every
    // mail but sign-in and security ones waits for tomorrow from the third project on (KI-519). emails/budget has its tests.
    EMAIL_DAILY_CAP: "100000",
    // P3-02: AI review help can be on (the fake provider; the flag itself is off until a spec turns it on).
    // P4-01: the Market is on for the whole run (the flag-off 404 and nav: unit + authz tests), so the customer
    // shell and its visual baselines are the same in every spec; a spec never switches it.
    FLAG_MARKETPLACE: "true",
    REDIS_KEY_PREFIX: "e2e:",
    REVIEW_CODE_SHA256: createHash("sha256").update(E2E_REVIEW_CODE).digest("hex"),
    // As behind Caddy: the client IP is the right-most X-Forwarded-For hop, which every test sets to its own
    // address (support/test.ts), so per-IP limits run as on staging instead of being skipped for "local".
    TRUSTED_PROXY: "caddy",
    NEXT_DIST_DIR: ".next-e2e",
    // P0-13: the browser Sentry SDK loads as on staging; without SENTRY_DSN the tunnel drops its envelopes.
    NEXT_PUBLIC_SENTRY_ENABLED: "true",
    // P0-13: analytics configured as on staging, so the consent notice and loader are built in.
    NEXT_PUBLIC_UMAMI_PATH: "/u",
    NEXT_PUBLIC_UMAMI_WEBSITE_ID: "0a3e5c1e-1111-4222-8333-444455556666",
  };
}
