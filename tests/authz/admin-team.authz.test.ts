import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { readAdminTeamPage } from "@/server/services/admin-team";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  changeAdminRoleAction,
  inviteAdminAction,
  removeAdminAction,
  resendAdminInviteAction,
  resetAdminSecondFactorAction,
  revokeAdminInviteAction,
  stepUpForAdminTeamAction,
} = await import("@/features/admin/team/actions");

/**
 * P2-15 (plan §1): the Team page and every team change are for the admin owner only; support, moderator, finance,
 * shop teams, customers, anonymous callers and view-as sessions are refused. Allowed calls on random ids reach the
 * service's lookup (NOT_FOUND) or, for a new invite, its step-up (MFA_REQUIRED: no grant). What allowed calls do:
 * tests/integration/admin-team.test.ts.
 */
const OWNER = ["admin_owner"] as const;

let secrets = new Map<string, string>();

beforeAll(async () => {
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

/** The Team page's read behind the admin gate the pages use (any admin role), as an action-shaped result. */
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

authzMatrix("service readAdminTeamPage (/admin/team)", {
  allow: OWNER,
  run: () => adminService((scope) => readAdminTeamPage(scope)),
});

authzMatrix("stepUpForAdminTeamAction", {
  // The owner's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() =>
      stepUpForAdminTeamAction({ code, for: { action: "remove", userId: newId() } }),
    );
  },
});

authzMatrix("inviteAdminAction", {
  allow: OWNER,
  allowCodes: ["MFA_REQUIRED"],
  run: () =>
    withSession(() =>
      inviteAdminAction({ email: `authz.${newId()}@test.moz.invalid`, role: "support" }),
    ),
});

authzMatrix("resendAdminInviteAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => resendAdminInviteAction({ inviteId: newId() })),
});

authzMatrix("revokeAdminInviteAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => revokeAdminInviteAction({ inviteId: newId() }),
});

authzMatrix("changeAdminRoleAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => changeAdminRoleAction({ userId: newId(), role: "finance" })),
});

authzMatrix("removeAdminAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => removeAdminAction({ userId: newId() })),
});

authzMatrix("resetAdminSecondFactorAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => resetAdminSecondFactorAction({ userId: newId() })),
});
