import { vi } from "vitest";

/**
 * Unit tests only: stubs a valid staging/production server environment on top of the local one, so a test
 * can exercise deployed-only branches. Keep in step with the staging/production rules in src/server/env.ts (P0-19).
 */
export function stubDeployedEnv(appEnv: "staging" | "production"): void {
  vi.stubEnv("NODE_ENV", "production"); // deployed environments run a production build (env cross-check)
  vi.stubEnv("APP_ENV", appEnv);
  vi.stubEnv(
    "APP_URL",
    appEnv === "production" ? "https://mozrewards.co.uk" : "https://staging.mozrewards.co.uk",
  );
  vi.stubEnv("EMAIL_PROVIDER", "resend");
  vi.stubEnv("EMAIL_API_KEY", "re_test_key");
  vi.stubEnv("EMAIL_FALLBACK_PROVIDER", "brevo");
  vi.stubEnv("EMAIL_FALLBACK_API_KEY", "xkeysib_test_key");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "0x4AAAAAAA-test-only-secret");
  vi.stubEnv("ALERT_EMAILS", "dev-a@test.moz.invalid,dev-b@test.moz.invalid");
  vi.stubEnv("TRUSTED_PROXY", appEnv === "production" ? "cloudflare" : "caddy");
  vi.stubEnv("REDIS_URL", "rediss://:test-only@redis.invalid:6380");
  vi.stubEnv("REDIS_CACHE_URL", "rediss://:test-only@redis-cache.invalid:6380");
  vi.stubEnv("REDIS_KEY_PREFIX", `${appEnv}:`);
  // Storage as deployed (R2 over https, uploads served from their own cdn. origin; C-128), never the laptop's
  // MinIO on http://localhost from .env.local.
  const domain = appEnv === "production" ? "mozrewards.co.uk" : "staging.mozrewards.co.uk";
  vi.stubEnv("S3_ENDPOINT", "https://test-account.r2.cloudflarestorage.com");
  vi.stubEnv("S3_FORCE_PATH_STYLE", "false");
  vi.stubEnv("S3_PUBLIC_BASE_URL", `https://cdn.${domain}`);
  // P3-07: the VAPID contact is our own outside local/test (a laptop's .env.local keeps the example address).
  vi.stubEnv("VAPID_SUBJECT", `https://${domain}`);
  // A deployment without an admin IP allowlist (a developer's .env.local may carry a blank one, which a
  // deployed environment refuses).
  vi.stubEnv("ADMIN_IP_ALLOWLIST", undefined);
  // P5-07: security.txt's config, required in production only (committed in infra/deploy/production.env).
  if (appEnv === "production") {
    vi.stubEnv("SECURITY_CONTACT", "mailto:security@test.moz.invalid");
    vi.stubEnv("SECURITY_TXT_EXPIRES", "2027-12-01T00:00:00Z");
  }
}
