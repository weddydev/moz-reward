import { beforeAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import {
  listPendingCustomerRequests,
  readAdminCustomerDetail,
} from "@/server/services/admin-customers";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  approveRecoveryAction,
  blockCustomerAction,
  cancelRecoveryAction,
  eraseCustomerAction,
  findRecoveryShopsAction,
  openDataRequestAction,
  openRecoveryAction,
  searchCustomersAction,
  stepUpForEraseAction,
  stepUpForRecoveryAction,
  unblockCustomerAction,
} = await import("@/features/admin/customers/actions");

/**
 * P2-13 (plan §1): the Customers lookup, a customer's page, the data requests page, block and unblock, recovery
 * (open, step-up, approve, cancel, the shop picker) and data requests are for admin owner and support; erasure and
 * its step-up for the admin owner only; moderators, finance, shop teams, customers, anonymous callers and view-as sessions are refused. A random
 * account id takes an allowed admin to the definer's lookup (NOT_FOUND). What allowed calls do (sessions ended,
 * sign-in refused, the reason kept out of audit): tests/integration/admin-customers.test.ts.
 */
const ACTORS = ["admin_owner", "admin_support"] as const;
const ERASERS = ["admin_owner"] as const;
const REASON = "Repeated abuse reported by three shops.";

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  // The step-up checks a real code: owner and support (and the viewing admins) get authenticator apps.
  const stepping = ROLES.filter((r) => {
    const as = VIEWING_AS[r] ?? r;
    return as === "admin_owner" || as === "admin_support";
  });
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

/** The caller's current authenticator code (a fresh second-factor budget for each run). */
async function myCode(): Promise<string> {
  await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
  const userId = (await currentPrincipal())?.userId ?? "";
  return currentTotp(secrets.get(userId));
}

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

authzMatrix("searchCustomersAction", {
  allow: ACTORS,
  run: () => searchCustomersAction({ q: "Nobody Here", filter: "", after: null }),
});

authzMatrix("blockCustomerAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => blockCustomerAction({ userId: newId(), reason: REASON }),
});

authzMatrix("unblockCustomerAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => unblockCustomerAction({ userId: newId(), reason: REASON }),
});

authzMatrix("service readAdminCustomerDetail (customer page)", {
  allow: ACTORS,
  run: () => adminService((scope) => readAdminCustomerDetail(scope, newId())),
});

authzMatrix("service listPendingCustomerRequests (data requests page)", {
  allow: ACTORS,
  run: () => adminService((scope) => listPendingCustomerRequests(scope)),
});

authzMatrix("findRecoveryShopsAction", {
  allow: ACTORS,
  run: () => findRecoveryShopsAction({ q: "Nowhere Café" }),
});

authzMatrix("openRecoveryAction", {
  // Proofs that match no member: the one generic refusal (VALIDATION), audited.
  allow: ACTORS,
  allowCodes: ["VALIDATION"],
  run: () =>
    openRecoveryAction({
      memberId: "ABC234",
      phone: "07400 123456",
      shopId: newId(),
      newEmail: "new.address@example.com",
    }),
});

authzMatrix("stepUpForRecoveryAction", {
  // The admin's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: ACTORS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForRecoveryAction({ recoveryId: newId(), code }));
  },
});

authzMatrix("approveRecoveryAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => approveRecoveryAction({ recoveryId: newId() })),
});

authzMatrix("cancelRecoveryAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => cancelRecoveryAction({ recoveryId: newId() }),
});

authzMatrix("openDataRequestAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => openDataRequestAction({ userId: newId(), kind: "deletion" }),
});

authzMatrix("stepUpForEraseAction", {
  allow: ERASERS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() => stepUpForEraseAction({ userId: newId(), code }));
  },
});

authzMatrix("eraseCustomerAction", {
  allow: ERASERS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => eraseCustomerAction({ userId: newId(), memberId: "ABC234" })),
});
