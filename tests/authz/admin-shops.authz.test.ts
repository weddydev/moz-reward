import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { listAdminShopsPage, readAdminShopDetail } from "@/server/services/admin-shops";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { exitViewAsAction, startViewAsAction } =
  await import("@/features/admin/shops/view-as-actions");
const { closeShopAction, restoreShopAction, stepUpForShopCloseAction, suspendShopAction } =
  await import("@/features/admin/shops/actions");

const { resetStaffTwoStepAction, stepUpForStaffTwoStepResetAction } =
  await import("@/features/admin/shops/reset-two-step-actions");

/**
 * P2-12 (plan §1): the shops list and a shop's page are read by admin owner/support, who also suspend and restore;
 * only the admin owner closes (with a TOTP step-up for that shop). View as shop: only admin owner/support start or exit a read-only view of a shop; moderators,
 * finance, shop teams, customers and anonymous callers are refused. A random shop id takes an allowed admin to the
 * lookup (NOT_FOUND); exiting with no open view is a no-op. What allowed calls do, and that every shop action and
 * route stays FORBIDDEN inside a view: tests/integration/view-as.test.ts. P5-14: only the admin owner resets a shop
 * member's two-step; its refusals and cross-shop cases: tests/integration/staff-second-factor-reset.test.ts.
 */
const VIEWERS = ["admin_owner", "admin_support"] as const;
const ACTORS = VIEWERS;
const CLOSERS = ["admin_owner"] as const;
const REASON = "Owner asked us to pause the shop while they refit.";

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  // The closers' authenticator apps (the step-up checks a real code), the viewing admin's too.
  const closers = ROLES.filter((r) => (VIEWING_AS[r] ?? r) === "admin_owner");
  secrets = await giveAuthenticators(
    closers.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
});

/** A service read behind the admin gate the pages use (any admin role), as an action-shaped result. */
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

/** The matrix principals carry no auth session id; a view is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, fn);
}

authzMatrix("startViewAsAction", {
  allow: VIEWERS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => startViewAsAction({ shopId: newId() })),
});

authzMatrix("exitViewAsAction", {
  allow: VIEWERS,
  run: () => exitViewAsAction({}),
});

authzMatrix("suspendShopAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => suspendShopAction({ shopId: newId(), reason: REASON }),
});

authzMatrix("restoreShopAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => restoreShopAction({ shopId: newId(), reason: REASON }),
});

authzMatrix("stepUpForShopCloseAction", {
  // The admin's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: CLOSERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    const userId = (await currentPrincipal())?.userId ?? "";
    const code = currentTotp(secrets.get(userId));
    return withSession(() => stepUpForShopCloseAction({ shopId: newId(), code }));
  },
});

authzMatrix("closeShopAction", {
  allow: CLOSERS,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    withSession(() => closeShopAction({ shopId: newId(), reason: REASON, confirmCode: "ABC234" })),
});

authzMatrix("stepUpForStaffTwoStepResetAction", {
  allow: CLOSERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    const userId = (await currentPrincipal())?.userId ?? "";
    const code = currentTotp(secrets.get(userId));
    return withSession(() =>
      stepUpForStaffTwoStepResetAction({ shopId: newId(), userId: newId(), code }),
    );
  },
});

authzMatrix("resetStaffTwoStepAction", {
  // Someone who isn't on that shop's team: the lookup refuses even the admin owner (NOT_FOUND).
  allow: CLOSERS,
  allowCodes: ["NOT_FOUND"],
  run: (w) =>
    withSession(() =>
      resetStaffTwoStepAction({
        shopId: w.shopA.id,
        userId: newId(),
        numberLost: true,
        checkedBy: "met_in_person",
      }),
    ),
});

authzMatrix("service listAdminShopsPage (shops list page)", {
  allow: VIEWERS,
  run: () =>
    adminService((scope) =>
      listAdminShopsPage(scope, {
        filters: {
          status: null,
          plan: "monthly",
          region: null,
          category: null,
          namePattern: null,
          code: null,
        },
        after: null,
      }),
    ),
});

authzMatrix("service readAdminShopDetail (shop page)", {
  allow: VIEWERS,
  allowCodes: ["NOT_FOUND"],
  run: () => adminService((scope) => readAdminShopDetail(scope, newId())),
});
