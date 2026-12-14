import { vi } from "vitest";
import { newId } from "@/lib/id";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import {
  COMPLAINT_HANDLERS,
  listComplaintsForAdmin,
  readComplaintForAdmin,
} from "@/server/services/complaints";
import { authzMatrix, type Role } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { makeComplaintAction } = await import("@/features/me/actions");
const { progressComplaintAction } = await import("@/features/admin/customers/actions");

/**
 * P5-01 step E, C-314 (plan §13 [24] [27]): a data protection complaint is made by any signed-in account about its
 * own data (the user id is the session's, never the input); signed out is refused. Only an admin owner or support
 * reads the queue and a complaint's detail, and moves one on; moderators, finance, shop teams, customers, signed-out
 * callers and view-as sessions behave as their role does. A random complaint id takes an allowed admin to NOT_FOUND.
 * Real rows (limits, forward only, own complaint, erasure, retention, DSAR) are proven in
 * tests/integration/complaints.test.ts.
 */
const SIGNED_IN: Role[] = [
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
];
const HANDLERS: Role[] = ["admin_owner", "admin_support"];

/** The complaint pages' gate (owner and support), then the service, as an action-shaped result. */
async function complaintPage(run: (scope: AdminScope) => Promise<unknown>) {
  try {
    const scope = await requireAdminRole(COMPLAINT_HANDLERS, await currentPrincipal());
    return { ok: true as const, data: await run(scope) };
  } catch (err) {
    if (isAppError(err))
      return { ok: false as const, error: { code: err.code, message: err.message } };
    throw err;
  }
}

authzMatrix("makeComplaintAction", {
  allow: SIGNED_IN,
  run: async () => {
    // The no-MFA columns are the same accounts as their MFA ones: a fresh once-a-minute bucket for each run.
    const userId = (await currentPrincipal())?.userId ?? "";
    await limiterRedis().del(limiterKey(`complaints:burst:${userId}`));
    return makeComplaintAction({
      about: "other",
      details: "Matrix complaint about how my data was used.",
    });
  },
});

authzMatrix("progressComplaintAction", {
  allow: HANDLERS,
  allowCodes: ["NOT_FOUND"],
  run: () => progressComplaintAction({ id: newId(), to: "acknowledged" }),
});

authzMatrix("service listComplaintsForAdmin (requests page, Complaints)", {
  allow: HANDLERS,
  run: () => complaintPage((scope) => listComplaintsForAdmin(scope)),
});

authzMatrix("service readComplaintForAdmin (complaint detail page)", {
  allow: HANDLERS,
  allowCodes: ["NOT_FOUND"],
  run: () => complaintPage((scope) => readComplaintForAdmin(scope, newId())),
});
