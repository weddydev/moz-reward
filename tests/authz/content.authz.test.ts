import { eq } from "drizzle-orm";
import { beforeAll, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { contentSettings, gamePlatformSettings } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readAwardCapCard } from "@/server/services/award-cap";
import { readContentSettingsEditor } from "@/server/services/content-settings-admin";
import { readGamePlatformSettingsCard } from "@/server/services/game";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { setAwardCapAction, stepUpForAwardCapAction } =
  await import("@/features/admin/content/actions");
const { saveContentSettingAction, saveGamePlatformSettingsAction } =
  await import("@/features/admin/content/settings-actions");

/**
 * C-97 (P2-15 plan §1, §5): the platform cap per award. Only the admin owner changes it (step-up `award-cap` bound to
 * the new values); the Content settings card is read by the owner and moderators. Allowed calls reach a stored grant,
 * or the save's step-up check (MFA_REQUIRED: no grant). What allowed calls do: tests/integration/award-cap.test.ts.
 */
const OWNER = ["admin_owner"] as const;

let secrets = new Map<string, string>();

beforeAll(async () => {
  // The platform game settings row 0121 inserts (each test file starts from emptied tables).
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
  const w = await world();
  const stepping = ROLES.filter((r) => (VIEWING_AS[r] ?? r) === "admin_owner");
  secrets = await giveAuthenticators(
    stepping.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
});

/** The matrix principals carry no auth session id; a step-up grant is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, fn);
}

async function myCode(): Promise<string> {
  await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
  const userId = (await currentPrincipal())?.userId ?? "";
  return currentTotp(secrets.get(userId));
}

/** The card's read behind the admin gate the page uses (any admin role), as an action-shaped result. */
async function adminService(run: (scope: AdminScope) => Promise<unknown>) {
  try {
    const scope = await requireAdminRole(
      ["owner", "support", "moderator", "finance"],
      await currentPrincipal(),
    );
    return { ok: true as const, data: await run(scope) };
  } catch (err) {
    if (isAppError(err))
      return { ok: false as const, error: { code: err.code, message: err.message } };
    throw err;
  }
}

authzMatrix("service readAwardCapCard (/admin/content)", {
  allow: ["admin_owner", "admin_moderator"],
  run: () => adminService((scope) => readAwardCapCard(scope)),
});

authzMatrix("stepUpForAwardCapAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForAwardCapAction({ code, pence: 40_000, gold: 400 }));
  },
});

authzMatrix("setAwardCapAction", {
  // No grant for these values: the owner is let through to the step-up check (MFA_REQUIRED).
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: () => withSession(() => setAwardCapAction({ pence: 40_100, gold: 401 })),
});

// P4-09 (plan §2 decision 10, §4): the Content settings editor. Content keys: owner and moderator; game settings: the
// owner alone (moderators read them, NOTE 14). Allowed calls name a base no row has, so they reach the version check
// (CONFLICT) and nothing is saved. What allowed calls do: tests/integration/content-settings-admin.test.ts.
const STALE = "2000-01-01T00:00:00.000000Z";

authzMatrix("service readContentSettingsEditor (/admin/content)", {
  allow: ["admin_owner", "admin_moderator"],
  run: () => adminService((scope) => readContentSettingsEditor(scope)),
});

authzMatrix("service readGamePlatformSettingsCard (/admin/content)", {
  allow: ["admin_owner", "admin_moderator"],
  run: () => adminService((scope) => readGamePlatformSettingsCard(scope)),
});

authzMatrix("saveContentSettingAction", {
  allow: ["admin_owner", "admin_moderator"],
  allowCodes: ["CONFLICT"],
  run: () =>
    saveContentSettingAction({
      key: "allowed_keyword_exceptions",
      value: ["vapour barrier"],
      baseUpdatedAt: STALE,
    }),
});

authzMatrix("saveGamePlatformSettingsAction", {
  allow: OWNER,
  allowCodes: ["CONFLICT"],
  run: () =>
    saveGamePlatformSettingsAction({
      settings: { eligiblePlaysPerDay: 5, bonusMaxGold: 20, thresholdMin: 5, thresholdMax: 100 },
      baseUpdatedAt: STALE,
    }),
});

it("[P4-09] content.setting.save key award_cap refused by the enum for admin owner (VALIDATION, nothing saved)", async () => {
  const w = await world();
  const stored = () =>
    db().select().from(contentSettings).where(eq(contentSettings.key, "award_cap"));
  const before = await stored();
  for (const key of ["award_cap", "review_help_daily_per_user"]) {
    const result = await runAsPrincipal(w.principals.admin_owner, () =>
      saveContentSettingAction({
        key: key as "review_chips",
        value: { pence: 100, gold: 1 },
        baseUpdatedAt: null,
      }),
    );
    expect(result, key).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  }
  expect(await stored()).toEqual(before);
});
