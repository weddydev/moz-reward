import { vi } from "vitest";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { fakeEmail } from "@/server/testing/factories";
import { authzMatrix } from "./harness";

// Outside a request: no headers.
vi.mock("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));

const { completePasswordResetAction, requestPasswordResetAction } =
  await import("@/features/auth/password-reset-actions");

/**
 * P5-14 (docs/plans/fu-A-pwreset.md): the forgotten password pages' actions are public by design. Asking answers the same
 * for everyone, whoever is signed in; using a link needs its token, and without a real one every caller gets the same
 * NOT_FOUND. What they do: tests/integration/password-reset-service.test.ts.
 */
const EVERYONE = [
  "anonymous",
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
] as const;

/** The matrix has no client address: every caller shares the strict bucket, which would run out half-way. */
async function clearLimits(): Promise<void> {
  const redis = limiterRedis();
  const keys = await redis.keys(limiterKey("*password-reset*"));
  if (keys.length > 0) await redis.del(...keys);
}

authzMatrix("requestPasswordResetAction", {
  allow: EVERYONE,
  run: async () => {
    await clearLimits();
    return requestPasswordResetAction({
      email: fakeEmail("authz-password-reset"),
      turnstileToken: TURNSTILE_BYPASS_TOKEN,
    });
  },
});

authzMatrix("completePasswordResetAction", {
  allow: EVERYONE,
  allowCodes: ["NOT_FOUND"],
  run: async () => {
    await clearLimits();
    return completePasswordResetAction({
      token: "A".repeat(43),
      password: "a-long-enough-password",
    });
  },
});
